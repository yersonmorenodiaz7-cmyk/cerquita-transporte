import 'react-native-url-polyfill/auto';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Linking, Modal, Platform, ScrollView, Share, StatusBar, StyleSheet, Text, TextInput, TouchableOpacity as T, Vibration, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import MapView, { Circle, Marker, Polyline, PROVIDER_GOOGLE } from 'react-native-maps';
import * as Location from 'expo-location';
import * as ImagePicker from 'expo-image-picker';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { extractTextFromImage, isSupported } from 'expo-text-extractor';

// ===== Configuración (la llave anon es pública; la seguridad la dan las políticas RLS de Supabase) =====
const SB_URL = 'https://bwcluuunbaxpmdpscekg.supabase.co';
const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJ3Y2x1dXVuYmF4cG1kcHNjZWtnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTMzODM3NDYsImV4cCI6MjEwODk1OTc0Nn0.0Pi0yGf_fHVBjWJJdlkxO6yVvEa1_RBY4-izbsMCDCs';
const WEB = 'https://yersonmorenodiaz7-cmyk.github.io/cerquita-transporte/';
// Cupones de comercios de Cerquita Domicilios (servicio público de solo lectura, sin llaves)
const DOMI_PROMOS = 'https://rlaxqsuxemawtiizvicq.supabase.co/functions/v1/promos-cruzadas';
const DOMI_APP = 'com.proasech.cerquita';
const supabase = createClient(SB_URL, SB_KEY, { auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false } });

// ===== Reporte automático de errores (para «Salud del sistema» en el panel) =====
let APP_VER = '';
try { APP_VER = require('./app.json').expo.version || ''; } catch (e) { }
const _reported = new Set();
const reportError = (err, screen) => {
  try {
    const msg = String(err?.message || err || '').slice(0, 500);
    if (!msg || _reported.has(msg) || _reported.size > 20) return;
    _reported.add(msg);
    supabase.rpc('report_app_error', { p_message: msg, p_stack: String(err?.stack || '').slice(0, 3000), p_screen: screen || null, p_platform: Platform.OS, p_os: String(Platform.Version), p_version: APP_VER }).then(() => { }, () => { });
  } catch (e) { }
};
if (global.ErrorUtils?.setGlobalHandler) {
  const prevHandler = global.ErrorUtils.getGlobalHandler?.();
  global.ErrorUtils.setGlobalHandler((e, fatal) => { reportError(e, fatal ? 'cierre de la app' : 'general'); prevHandler && prevHandler(e, fatal); });
}

// Las notificaciones locales suenan y vibran aunque la app esté en segundo plano
Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldShowAlert: false, shouldShowBanner: false, shouldShowList: false, shouldPlaySound: false, shouldSetBadge: false }) });

// Tarea en segundo plano: mantiene la ubicación del conductor al día aunque la app esté minimizada
const BG_TASK = 'cerquita-bg-location';
TaskManager.defineTask(BG_TASK, async ({ data, error }) => {
  if (error || !data?.locations?.length) return;
  const c = data.locations[data.locations.length - 1].coords;
  const id = await AsyncStorage.getItem('cq_driver_id');
  if (!id) return;
  await supabase.from('driver_locations').upsert({ driver_id: id, lat: c.latitude, lng: c.longitude, heading: c.heading, updated_at: new Date().toISOString() });
});
const b64ToBuffer = b64 => { const bin = globalThis.atob(b64), bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); return bytes.buffer; };

const C = { p: '#1769ff', d: '#12a150', bg: '#f4f6f8', card: '#fff', br: '#dfe4e9', mut: '#66727e', fg: '#10181f', red: '#d92d3a' };
const ST = { searching: 'Buscando ofertas', accepted: 'Conductor en camino', arrived: 'Tu conductor llegó', ongoing: 'En viaje', completed: 'Viaje finalizado', cancelled: 'Cancelado', expired: 'Expirado' };
const ACT = ['searching', 'accepted', 'arrived', 'ongoing'];
const $c = n => '$' + Math.round(n || 0).toLocaleString('es-CO');
const hav = (a, b) => { const t = x => x * Math.PI / 180, h = Math.sin(t(b.lat - a.lat) / 2) ** 2 + Math.cos(t(a.lat)) * Math.cos(t(b.lat)) * Math.sin(t(b.lng - a.lng) / 2) ** 2; return 12742 * Math.asin(Math.sqrt(h)); };
const q = async p => { const { data, error } = await p; if (error) { console.log(error.message); return undefined; } return data; };
const m = async p => { const { error } = await p; if (error) { Alert.alert('CERQUITA', error.message); return false; } return true; };
const nameOf = async (lat, lng) => { try { const [a] = await Location.reverseGeocodeAsync({ latitude: lat, longitude: lng }); return [a?.street || a?.name, a?.district || a?.city].filter(Boolean).join(', ') || 'Punto seleccionado'; } catch (e) { return 'Punto seleccionado'; } };
const pt = o => ({ latitude: o.lat, longitude: o.lng });
// Tarifa recomendada (misma fórmula que el servidor)
const fareFor = (cfg, cc, km, code) => { km = Math.max(.3, km); const kk = Math.round(km * 10) / 10; const ref = Math.round(Math.max(cc.min_fare || 0, cfg.base_fare * cc.base_multiplier + kk * cc.per_km) / 500) * 500; return { km: kk, min: Math.max(4, Math.ceil(km / (code === 'moto' ? 30 : 24) * 60)), ref, lo: Math.ceil(ref * cfg.min_offer_pct / 100), hi: Math.floor(ref * cfg.max_offer_pct / 100) }; };
// Suspensiones: textos de fecha y tiempo restante
const isForever = u => String(u || '').includes('infinity');
const untilTxt = u => !u ? '' : isForever(u) ? 'hasta nuevo aviso' : 'hasta el ' + new Date(u).toLocaleString('es-CO', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const leftTxt = u => { if (!u || isForever(u)) return ''; const t = Math.max(0, new Date(u).getTime() - Date.now()) / 60000, h = Math.floor(t / 60); return h >= 24 ? `Faltan ${Math.floor(h / 24)} d ${h % 24} h` : `Faltan ${h} h ${Math.round(t % 60)} min`; };
// Búsqueda de direcciones: primero el servidor (Google), si no responde usa el buscador del celular
const searchPlaces = async (text, near, city) => {
  const t = String(text || '').trim();
  if (t.length < 3) return [];
  try {
    const { data } = await supabase.functions.invoke('geocode', { body: { q: city && !t.includes(',') ? `${t}, ${city}` : t, lat: near?.lat, lng: near?.lng } });
    if (data?.results?.length) return data.results.filter(x => Number.isFinite(x.lat) && Number.isFinite(x.lng)).map(x => ({ lat: x.lat, lng: x.lng, name: x.name && !x.address.startsWith(x.name) ? `${x.name}, ${x.address}` : x.address }));
  } catch (e) {}
  // Respaldo: geocodificador del celular con varias formas de escribir la dirección colombiana
  const base = t.replace(/\s*(#|No\.?|N°|nro\.?)\s*/gi, ' # ').replace(/\s+/g, ' ').trim();
  const withCity = s => (city && !s.includes(',') ? `${s}, ${city}` : s) + ', Colombia';
  const variants = [...new Set([withCity(base), withCity(base.replace(/ # /g, ' ')), withCity(base.replace(/ # /g, ' No. '))])];
  const out = [];
  for (const v of variants) {
    try {
      const res = await Location.geocodeAsync(v);
      for (const r of res.slice(0, 2)) {
        if (out.some(o => Math.abs(o.lat - r.latitude) < 0.0005 && Math.abs(o.lng - r.longitude) < 0.0005)) continue;
        if (near && hav(near, { lat: r.latitude, lng: r.longitude }) > 80) continue;
        out.push({ lat: r.latitude, lng: r.longitude, name: null });
      }
    } catch (e) {}
    if (out.length >= 3) break;
  }
  for (const o of out) o.name = await nameOf(o.lat, o.lng);
  return out;
};
// Contactos de confianza (se guardan solo en el celular)
const CK = 'cq_contacts';
// WhatsApp de soporte de CERQUITA
const SUPPORT_WA = '573217955639';
const supportWA = (msg = 'Hola, necesito ayuda con la app CERQUITA.') => Linking.openURL(`https://wa.me/${SUPPORT_WA}?text=${encodeURIComponent(msg)}`).catch(() => Alert.alert('CERQUITA', 'Escríbenos por WhatsApp al 321 795 5639.'));
const loadContacts = async () => { try { return JSON.parse(await AsyncStorage.getItem(CK)) || []; } catch (e) { return []; } };
const saveContacts = list => AsyncStorage.setItem(CK, JSON.stringify(list));
const waPhone = p => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 ? '57' + d : d; };
// Foto del conductor (solo la ve el pasajero que recibió su oferta)
const usePhoto = driverId => {
  const [u, setU] = useState(null);
  useEffect(() => {
    let alive = true; setU(null);
    if (!driverId) return;
    (async () => {
      try {
        const { data: p } = await supabase.rpc('driver_photo_path', { p_driver: driverId });
        if (!p || !alive) return;
        const { data } = await supabase.storage.from('driver-docs').createSignedUrl(p, 3600);
        if (alive && data?.signedUrl) setU(data.signedUrl);
      } catch (e) {}
    })();
    return () => { alive = false; };
  }, [driverId]);
  return u;
};

// ===== Componentes básicos =====
const Btn = ({ t, onPress, color = C.p, ghost, small, style }) => (
  <T onPress={onPress} style={[s.btn, { backgroundColor: ghost ? 'transparent' : color, borderColor: ghost ? C.br : color, paddingVertical: small ? 8 : 13 }, style]}>
    <Text style={{ color: ghost ? C.fg : '#fff', fontWeight: '700' }}>{t}</Text>
  </T>
);
const Chip = ({ t, on, onPress, color }) => (
  <T onPress={onPress} style={[s.chip, on && { backgroundColor: color, borderColor: color }]}><Text style={{ color: on ? '#fff' : C.fg }}>{t}</Text></T>
);
const Card = ({ children }) => <View style={s.card}>{children}</View>;
const Mut = ({ children }) => <Text style={{ color: C.mut, fontSize: 13 }}>{children}</Text>;
const Input = props => <TextInput placeholderTextColor={C.mut} {...props} style={[s.input, props.style]} />;
const Avatar = ({ driverId, name, size = 52 }) => {
  const u = usePhoto(driverId);
  if (u) return <Image source={{ uri: u }} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: C.bg }} />;
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: '#e7f6ed', alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#0c7a3b', fontWeight: '800', fontSize: size * 0.4 }}>{(name || '?').trim().charAt(0).toUpperCase()}</Text></View>;
};
const Popup = ({ open, onClose, icon, iconBg, title, children, btn = 'Entendido', color = C.p, extra }) => (
  <Modal visible={!!open} transparent animationType="fade" onRequestClose={onClose}>
    <View style={s.dim}>
      <View style={s.popup}>
        <View style={[s.popIcon, { backgroundColor: iconBg }]}><Text style={{ fontSize: 30 }}>{icon}</Text></View>
        <Text style={{ fontSize: 21, fontWeight: '800', textAlign: 'center', color: C.fg, marginBottom: 8 }}>{title}</Text>
        {children}
        <Btn t={btn} color={color} onPress={onClose} style={{ marginTop: 14 }} />
        {extra}
      </View>
    </View>
  </Modal>
);

// ===== Raíz: sesión =====
// Si algo falla al dibujar la app, muestra el error en pantalla en vez de cerrarse sin explicación
class Boundary extends React.Component {
  state = { err: null };
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err) { reportError(err, 'pantalla'); }
  render() {
    if (!this.state.err) return this.props.children;
    return (
      <ScrollView contentContainerStyle={{ padding: 20, paddingTop: 80 }}>
        <Text style={s.h}>Algo falló en la app</Text>
        <Mut>Toma una captura de esta pantalla y envíasela a soporte.</Mut>
        <Text selectable style={{ color: C.red, marginVertical: 12 }}>{String(this.state.err?.stack || this.state.err).slice(0, 900)}</Text>
        <Btn t="Reintentar" onPress={() => this.setState({ err: null })} />
        <Btn t="Cerrar sesión" ghost onPress={() => supabase.auth.signOut().then(() => this.setState({ err: null }))} style={{ marginTop: 8 }} />
      </ScrollView>
    );
  }
}

export default function App() {
  const [session, setSession] = useState(null), [ready, setReady] = useState(false);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data: l } = supabase.auth.onAuthStateChange((_e, sess) => setSession(sess));
    const app = AppState.addEventListener('change', st => { if (st === 'active') supabase.auth.startAutoRefresh(); else supabase.auth.stopAutoRefresh(); });
    return () => { l.subscription.unsubscribe(); app.remove(); };
  }, []);
  return (
    <View style={s.root}>
      <StatusBar barStyle="dark-content" />
      <Boundary>{!ready ? <ActivityIndicator style={{ flex: 1 }} size="large" color={C.p} /> : session ? <Main user={session.user} /> : <Auth />}</Boundary>
    </View>
  );
}

// Campo del ingreso (definido fuera para que el teclado no se cierre al escribir)
const Field = ({ icon, children, right }) => <View style={s.aField}><Text style={{ fontSize: 17, marginRight: 8 }}>{icon}</Text><View style={{ flex: 1 }}>{children}</View>{right}</View>;
function Auth() {
  // Pantallas: 'w' bienvenida, 'in' ingresar, 'up' crear cuenta (estilo inDrive; mismo correo y contraseña de siempre)
  const [scr, setScr] = useState('w'), [email, setEmail] = useState(''), [pass, setPass] = useState(''), [name, setName] = useState(''), [phone, setPhone] = useState(''), [busy, setBusy] = useState(false), [show, setShow] = useState(false), [ok, setOk] = useState(false);
  const up = scr === 'up';
  const errEs = msg => /invalid login/i.test(msg) ? 'Correo o contraseña incorrectos.' : /not confirmed/i.test(msg) ? 'Tu correo aún no está confirmado. Revisa tu bandeja de entrada (y la carpeta de spam).' : /already registered|already exists/i.test(msg) ? 'Ese correo ya tiene una cuenta. Toca «Ingresar».' : msg;
  const go = async () => {
    if (!email.trim() || pass.length < 8) return Alert.alert('CERQUITA', 'Escribe tu correo y una contraseña de mínimo 8 caracteres.');
    if (up) {
      if (name.trim().length < 3) return Alert.alert('CERQUITA', 'Escribe tu nombre completo.');
      if (phone.replace(/\D/g, '').length !== 10) return Alert.alert('CERQUITA', 'Escribe tu celular de 10 números (ej: 3001234567).');
      if (!ok) return Alert.alert('CERQUITA', 'Para crear tu cuenta debes aceptar los Términos y la Política de privacidad.');
    }
    setBusy(true);
    if (!up) { const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pass }); if (error) Alert.alert('CERQUITA', errEs(error.message)); }
    else {
      const cel = '+57' + phone.replace(/\D/g, '');
      const { data, error } = await supabase.auth.signUp({ email: email.trim(), password: pass, options: { data: { full_name: name.trim(), phone: cel } } });
      if (error) Alert.alert('CERQUITA', errEs(error.message));
      else if (!data.session) { Alert.alert('CERQUITA', 'Cuenta creada. Revisa tu correo para confirmarla y luego ingresa.'); setScr('in'); }
    }
    setBusy(false);
  };
  const forgot = async () => {
    if (!email.trim()) return Alert.alert('CERQUITA', 'Escribe tu correo arriba y vuelve a tocar «¿Olvidaste tu contraseña?».');
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: WEB + 'reset.html' });
    Alert.alert('CERQUITA', error ? error.message : 'Te enviamos un correo con un enlace para crear una nueva contraseña.');
  };
  const top = Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 16 : 60;
  const fieldTxt = { fontSize: 16, color: C.fg, paddingVertical: 12 };
  if (scr === 'w') return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 24, paddingTop: top, backgroundColor: C.card }}>
      <Text style={[s.logo, { fontSize: 24 }]}>📍 CERQUITA</Text>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 260 }}>
        <View style={{ width: 230, height: 230, borderRadius: 115, backgroundColor: '#e8f0ff', alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 96 }}>🚕</Text>
          <View style={{ position: 'absolute', top: 30, right: 18, backgroundColor: C.d, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 5 }}><Text style={{ color: '#fff', fontWeight: '800' }}>$ tu precio</Text></View>
          <Text style={{ position: 'absolute', bottom: 34, left: 30, fontSize: 36 }}>📍</Text>
        </View>
      </View>
      <Text style={{ fontSize: 30, fontWeight: '800', color: C.fg, lineHeight: 36 }}>Viaja al precio que tú propones</Text>
      <Text style={{ color: C.mut, fontSize: 15, marginTop: 8, marginBottom: 24 }}>Movilidad, cercanía, confianza y rapidez en tu ciudad</Text>
      <T onPress={() => setScr('in')} style={[s.aBig, { backgroundColor: C.d }]}><Text style={s.aBigT}>Ingresar</Text></T>
      <T onPress={() => setScr('up')} style={[s.aBig, { backgroundColor: C.card, borderWidth: 1.5, borderColor: C.br, marginTop: 10 }]}><Text style={[s.aBigT, { color: C.fg }]}>Crear cuenta</Text></T>
    </ScrollView>
  );
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, padding: 24, paddingTop: top, backgroundColor: C.card }} keyboardShouldPersistTaps="handled">
      <T onPress={() => setScr('w')} style={{ width: 44, height: 44, justifyContent: 'center', marginBottom: 10 }} accessibilityLabel="Volver"><Text style={{ fontSize: 26, color: C.fg }}>←</Text></T>
      <Text style={{ fontSize: 28, fontWeight: '800', color: C.fg }}>{up ? 'Crea tu cuenta' : 'Ingresa a tu cuenta'}</Text>
      <Text style={{ color: C.mut, fontSize: 15, marginTop: 6, marginBottom: 22 }}>{up ? 'Solo toma un minuto.' : 'Con el correo y la contraseña que registraste.'}</Text>
      {up && <Field icon="👤"><TextInput style={fieldTxt} placeholder="Nombre completo" placeholderTextColor={C.mut} value={name} onChangeText={setName} autoCapitalize="words" /></Field>}
      {up && <View style={s.aField}><Text style={{ fontSize: 16, color: C.fg, fontWeight: '700', paddingRight: 10, marginRight: 10, borderRightWidth: 1, borderRightColor: C.br }}>🇨🇴 +57</Text><TextInput style={[fieldTxt, { flex: 1 }]} placeholder="300 123 4567" placeholderTextColor={C.mut} value={phone} onChangeText={t => setPhone(t.replace(/[^0-9 ]/g, '').slice(0, 13))} keyboardType="phone-pad" /></View>}
      <Field icon="✉️"><TextInput style={fieldTxt} placeholder="correo@ejemplo.com" placeholderTextColor={C.mut} value={email} onChangeText={setEmail} autoCapitalize="none" autoCorrect={false} keyboardType="email-address" /></Field>
      <Field icon="🔒" right={<T onPress={() => setShow(v => !v)} style={{ padding: 6 }} accessibilityLabel={show ? 'Ocultar contraseña' : 'Ver contraseña'}><Text style={{ fontSize: 18 }}>{show ? '🙈' : '👁️'}</Text></T>}>
        <TextInput style={fieldTxt} placeholder={up ? 'Contraseña (mínimo 8)' : 'Contraseña'} placeholderTextColor={C.mut} value={pass} onChangeText={setPass} secureTextEntry={!show} autoCapitalize="none" onSubmitEditing={go} />
      </Field>
      {!up && <T onPress={forgot} style={{ alignSelf: 'flex-end', paddingVertical: 4 }}><Text style={{ color: C.p, fontWeight: '600' }}>¿Olvidaste tu contraseña?</Text></T>}
      {up && <T onPress={() => setOk(v => !v)} style={{ flexDirection: 'row', alignItems: 'flex-start', marginTop: 4 }}>
        <View style={{ width: 22, height: 22, borderRadius: 6, borderWidth: 2, borderColor: ok ? C.d : C.br, backgroundColor: ok ? C.d : C.card, alignItems: 'center', justifyContent: 'center', marginRight: 10, marginTop: 1 }}>{ok && <Text style={{ color: '#fff', fontWeight: '800', fontSize: 13 }}>✓</Text>}</View>
        <Text style={{ flex: 1, color: C.mut, fontSize: 13 }}>Acepto los <Text style={{ color: C.p }} onPress={() => Linking.openURL(WEB + 'terminos.html')}>Términos y condiciones</Text> y la <Text style={{ color: C.p }} onPress={() => Linking.openURL(WEB + 'privacidad.html')}>Política de privacidad</Text>.</Text>
      </T>}
      <View style={{ flex: 1, minHeight: 24 }} />
      <T onPress={busy ? undefined : go} style={[s.aBig, { backgroundColor: C.d, opacity: busy ? 0.7 : 1 }]}>{busy ? <ActivityIndicator color="#fff" /> : <Text style={s.aBigT}>{up ? 'Crear mi cuenta' : 'Entrar'}</Text>}</T>
      <T onPress={() => setScr(up ? 'in' : 'up')} style={{ paddingVertical: 14 }}><Text style={{ textAlign: 'center', color: C.mut, fontSize: 14 }}>{up ? '¿Ya tienes cuenta? ' : '¿No tienes cuenta? '}<Text style={{ color: C.p, fontWeight: '700' }}>{up ? 'Ingresa aquí' : 'Créala aquí'}</Text></Text></T>
    </ScrollView>
  );
}

// ===== Principal: datos compartidos y tiempo real =====
function Main({ user }) {
  const uid = user.id;
  const [menuOpen, setMenuOpen] = useState(false), [sheet, setSheet] = useState(null);
  const [role, setRole] = useState('p'), [B, setB] = useState(null), [D, setD] = useState({ offers: [], req: [], mo: [], dh: [], rides: [], docs: [], wallet: [], seen: 0 });
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    const drv = (await q(supabase.from('drivers').select('*,vehicles(model,plate)').eq('user_id', uid).maybeSingle())) || null;
    const rides = (await q(supabase.from('rides').select('*').eq('passenger_id', uid).order('created_at', { ascending: false }).limit(30))) || [];
    const rated = new Set(((await q(supabase.from('ratings').select('ride_id').eq('from_user', uid))) || []).map(x => x.ride_id));
    const ride = rides.find(r => ACT.includes(r.status) || (r.status === 'completed' && !rated.has(r.id))) || null;
    let offers = [], pd = null, loc = null, pay = null, seen = 0;
    if (ride && ride.status === 'searching') seen = (await supabase.from('ride_views').select('id', { count: 'exact', head: true }).eq('ride_id', ride.id)).count || 0;
    if (ride) {
      if (ride.status === 'searching') offers = (await q(supabase.from('offers').select('*,drivers(display_name,rating_avg,pay_info,vehicles(model,plate,color))').eq('ride_id', ride.id).eq('status', 'pending').order('price'))) || [];
      else if (ride.driver_id) {
        pd = (await q(supabase.from('drivers').select('id,user_id,display_name,rating_avg,pay_info,vehicles(model,plate,color)').eq('id', ride.driver_id).maybeSingle())) || null;
        loc = (await q(supabase.from('driver_locations').select('lat,lng').eq('driver_id', ride.driver_id).maybeSingle())) || null;
        pay = (await q(supabase.from('payments').select('amount,discount_amount,status,method').eq('ride_id', ride.id).maybeSingle())) || null;
      }
    }
    let req = [], mo = [], cur = null, dh = [], dtrips = [], plan = null, docs = [], wallet = [];
    if (drv) {
      if (drv.online && drv.status === 'approved') req = ((await q(supabase.from('rides').select('*').eq('status', 'searching').eq('category', drv.category).order('created_at', { ascending: false }))) || []).filter(r => r.passenger_id !== uid);
      mo = (await q(supabase.from('offers').select('ride_id,price,status,expires_at').eq('driver_id', drv.id).order('created_at', { ascending: false }))) || [];
      wallet = (await q(supabase.from('wallet_transactions').select('amount,kind,note,created_at').eq('driver_id', drv.id).order('created_at', { ascending: false }).limit(8))) || [];
      docs = (await q(supabase.from('driver_documents').select('doc_type,status,created_at,detected_plate').eq('driver_id', drv.id).order('created_at'))) || [];
      cur = ((await q(supabase.from('rides').select('*,payments(commission_amount,discount_amount)').eq('driver_id', drv.id).in('status', ['accepted', 'arrived', 'ongoing']).limit(1))) || [])[0] || null;
      dh = (await q(supabase.from('payments').select('amount,commission_amount,rides!inner(driver_id,status)').eq('rides.driver_id', drv.id).eq('rides.status', 'completed').limit(100))) || [];
      dtrips = (await q(supabase.from('rides').select('*').eq('driver_id', drv.id).eq('status', 'completed').order('created_at', { ascending: false }).limit(20))) || [];
      plan = ((await q(supabase.from('driver_subscriptions').select('ends_at,plans(name,commission_pct)').eq('driver_id', drv.id).gt('ends_at', new Date().toISOString()).order('ends_at', { ascending: false }).limit(1))) || [])[0] || null;
    }
    const susp = (await q(supabase.rpc('my_suspension'))) || null;
    setD({ drv, ride, offers, pd, loc, req, mo, cur, dh, dtrips, plan, rides, pay, docs, wallet, seen, susp });
  }, [uid]);

  useEffect(() => {
    (async () => {
      const p = await q(supabase.from('profiles').select('*').eq('id', uid).single());
      const cfg = await q(supabase.from('settings').select('*').single());
      const cats = Object.fromEntries(((await q(supabase.from('service_categories').select('*').eq('active', true))) || []).map(c => [c.code, c]));
      setB({ p, cfg, cats });
      refresh();
    })();
    const deb = () => { clearTimeout(timer.current); timer.current = setTimeout(refresh, 300); };
    const ch = supabase.channel('cq-' + uid);
    ['rides', 'offers', 'driver_locations', 'ride_views'].forEach(t => ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, deb));
    ch.on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=eq.' + uid }, p => {
      // El aviso de llegada del conductor se muestra con su propia ventana en la pantalla del viaje
      if ((p.new.title || '').includes('Tu conductor llegó')) return;
      Alert.alert(p.new.title, p.new.body || '');
      if ((p.new.title || '').includes('uspen')) refresh();
    });
    ch.subscribe();
    return () => { clearTimeout(timer.current); supabase.removeChannel(ch); };
  }, [uid, refresh]);

  // Cuando un pasajero elige al conductor, la app lo lleva sola a la pantalla del viaje
  useEffect(() => { if (D.cur?.id) setRole('d'); }, [D.cur?.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', async st => {
      if (st !== 'active') return;
      try { await supabase.functions.invoke('wompi-sync'); } catch (e) {}
      refresh();
    });
    return () => sub.remove();
  }, [refresh]);

  useEffect(() => {
    (async () => {
      try {
        if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('solicitudes', { name: 'Solicitudes y avisos', importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 500, 300, 500], sound: 'default' });
        const perm = await Notifications.requestPermissionsAsync();
        if (!perm.granted) return;
        const tok = await Notifications.getExpoPushTokenAsync();
        await supabase.rpc('register_push_token', { p_token: tok.data, p_platform: Platform.OS });
      } catch (e) { console.log('push:', e?.message); }
    })();
  }, [uid]);

  if (!B || !B.cfg) return <ActivityIndicator style={{ flex: 1 }} size="large" color={C.p} />;
  const deleteAccount = () => Alert.alert('Eliminar mi cuenta', 'Se borrarán tus datos personales, fotos y documentos, y no podrás volver a entrar con esta cuenta. Los registros de viajes y de saldo se conservan sin tu nombre. Esta acción no se puede deshacer.', [
    { text: 'Cancelar', style: 'cancel' },
    { text: 'Sí, eliminar', style: 'destructive', onPress: async () => {
      const { error } = await supabase.rpc('delete_my_account');
      if (error) return Alert.alert('CERQUITA', error.message);
      await supabase.auth.signOut();
      Alert.alert('CERQUITA', 'Tu cuenta fue eliminada.');
    } },
  ]);
  const menu = () => Alert.alert('Mi cuenta', 'Opciones', [
    { text: 'Política de privacidad', onPress: () => Linking.openURL(WEB + 'privacidad.html') },
    { text: 'Eliminar mi cuenta', style: 'destructive', onPress: deleteAccount },
    { text: 'Cerrar', style: 'cancel' },
  ]);
  const staff = ['operador', 'supervisor', 'admin'].includes(B.p?.role);
  const props = { uid, cfg: B.cfg, cats: B.cats, D, refresh };
  const go = k => {
    if (['p', 'd', 'a'].includes(k)) return setRole(k);
    if (k === 'config') return menu();
    if (k === 'logout') return supabase.auth.signOut();
    if (k === 'promo') return Alert.alert('Códigos de descuento', 'Escribe tu código en el campo «Código de descuento» antes de tocar «Proponer mi precio». El descuento lo asume CERQUITA.');
    if (k === 'legal') return Alert.alert('Términos y privacidad', 'Elige qué quieres leer', [
      { text: 'Términos y condiciones', onPress: () => Linking.openURL(WEB + 'terminos.html') },
      { text: 'Política de privacidad', onPress: () => Linking.openURL(WEB + 'privacidad.html') },
      { text: 'Cerrar', style: 'cancel' },
    ]);
    setSheet(k);
  };
  return (
    <View style={{ flex: 1 }}>
      <View style={s.top}>
        <Text style={s.logo}>📍 CERQUITA</Text>
        {role !== 'p' && <Text style={{ color: role === 'd' ? C.d : '#6d4aff', fontWeight: '700', marginRight: 10 }}>{role === 'd' ? 'Modo conductor' : 'Admin'}</Text>}
        <T onPress={() => setMenuOpen(true)} accessibilityLabel="Abrir menú" style={s.burger}><Text style={{ fontSize: 22, color: C.fg }}>☰</Text></T>
      </View>
      <SideMenu open={menuOpen} onClose={() => setMenuOpen(false)} name={B.p?.full_name} role={role} staff={staff} go={go} />
      <InfoSheet k={sheet} onClose={() => setSheet(null)} uid={uid} rides={role === 'd' ? (D.dtrips || []) : (D.rides || [])} role={role} />
      {role === 'p' && <Passenger {...props} />}
      {role === 'd' && <Driver {...props} />}
      {role === 'a' && <ScrollView contentContainerStyle={{ padding: 12 }}><Card><Text style={s.h}>Administración</Text><Mut>El panel de administración (conductores, tarifas, viajes y alertas) está en la versión web.</Mut><Btn t="Abrir panel web" color="#6d4aff" onPress={() => Linking.openURL(WEB + 'admin.html')} style={{ marginTop: 10 }} /></Card></ScrollView>}
    </View>
  );
}

// ===== Menú lateral (☰ arriba a la derecha, como inDrive) =====
function SideMenu({ open, onClose, name, role, staff, go }) {
  const it = (icon, t, k) => <T key={k} onPress={() => { onClose(); setTimeout(() => go(k), 250); }} style={s.mItem}><Text style={{ fontSize: 20, width: 34 }}>{icon}</Text><Text style={{ fontSize: 16, color: C.fg }}>{t}</Text></T>;
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <View style={{ flex: 1, flexDirection: 'row', backgroundColor: 'rgba(0,0,0,0.4)' }}>
        <T style={{ flex: 1 }} onPress={onClose} activeOpacity={1} />
        <View style={s.drawer}>
          <ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 18, borderBottomWidth: 1, borderBottomColor: C.br, marginBottom: 6 }}>
              <View style={{ width: 48, height: 48, borderRadius: 24, backgroundColor: '#e8f0ff', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}><Text style={{ fontSize: 20, fontWeight: '800', color: C.p }}>{(name || '?').trim().charAt(0).toUpperCase()}</Text></View>
              <View style={{ flex: 1 }}><Text style={{ fontWeight: '800', fontSize: 17 }} numberOfLines={1}>{name || 'Mi cuenta'}</Text><Mut>{role === 'd' ? 'Modo conductor' : 'Modo pasajero'}</Mut></View>
            </View>
            {it('🏙️', 'Ciudad', 'city')}
            {it('🕘', 'Mis viajes', 'history')}
            {it('🛡️', 'Seguridad', 'safety')}
            {it('👥', 'Contactos de confianza', 'contacts')}
            {it('🏷️', 'Códigos de descuento', 'promo')}
            {it('🛍️', 'Cupones de comercios', 'cupones')}
            {it('⚙️', 'Configuración', 'config')}
            {it('📝', 'Mis reclamos', 'reclamos')}
            {it('💬', 'Ayuda y soporte', 'help')}
            {it('📄', 'Términos y privacidad', 'legal')}
            {staff && it('🛠️', 'Administración', 'a')}
            <Btn t={role === 'd' ? 'Modo pasajero' : 'Modo conductor'} color={role === 'd' ? C.p : C.d} onPress={() => { onClose(); go(role === 'd' ? 'p' : 'd'); }} style={{ marginTop: 16 }} />
            <T onPress={() => { onClose(); go('logout'); }}><Text style={{ color: C.red, textAlign: 'center', marginVertical: 16, fontWeight: '700' }}>Cerrar sesión</Text></T>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

// Hoja inferior genérica
const Sheet = ({ open, onClose, title, children }) => (
  <Modal visible={!!open} transparent animationType="slide" onRequestClose={onClose}>
    <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' }}>
      <View style={s.sheet}>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
          <Text style={[s.h, { flex: 1, marginBottom: 0 }]}>{title}</Text>
          <T onPress={onClose} style={{ padding: 6 }}><Text style={{ fontSize: 20, color: C.mut }}>✕</Text></T>
        </View>
        <ScrollView keyboardShouldPersistTaps="handled">{children}</ScrollView>
      </View>
    </View>
  </Modal>
);

// Contactos de confianza (lista guardada en el celular)
function Contacts({ onPick }) {
  const [list, setList] = useState([]), [n, setN] = useState(''), [p, setP] = useState('');
  useEffect(() => { loadContacts().then(setList); }, []);
  const add = async () => {
    if (!n.trim() || waPhone(p).length < 10) return Alert.alert('CERQUITA', 'Escribe el nombre y un celular de 10 números.');
    const l = [...list, { name: n.trim(), phone: p.trim() }]; setList(l); await saveContacts(l); setN(''); setP('');
  };
  const del = async i => { const l = list.filter((_, j) => j !== i); setList(l); await saveContacts(l); };
  return (
    <View>
      {list.length === 0 && <Mut>Aún no tienes contactos de confianza. Agrégalos para compartir tus viajes con un toque.</Mut>}
      {list.map((x, i) => (
        <View key={i} style={s.offer}>
          <View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>{x.name}</Text><Mut>{x.phone}</Mut></View>
          {onPick ? <Btn t="Enviar" small color={C.d} onPress={() => onPick(x)} /> : <Btn t="Quitar" ghost small onPress={() => del(i)} />}
        </View>
      ))}
      {!onPick && <View style={{ marginTop: 12 }}>
        <Input placeholder="Nombre (ej: Mamá)" value={n} onChangeText={setN} />
        <Input placeholder="Celular (ej: 3001234567)" value={p} onChangeText={setP} keyboardType="phone-pad" />
        <Btn t="Agregar contacto" onPress={add} />
      </View>}
    </View>
  );
}

function CityInfo() {
  const [c, setC] = useState('Buscando…');
  useEffect(() => { (async () => {
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') return setC('Activa el permiso de ubicación');
      const p = (await Location.getLastKnownPositionAsync()) || (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }));
      const [a] = await Location.reverseGeocodeAsync({ latitude: p.coords.latitude, longitude: p.coords.longitude });
      setC([a?.city || a?.subregion, a?.region].filter(Boolean).join(', ') || 'No identificada');
    } catch (e) { setC('No identificada'); }
  })(); }, []);
  return <View><Text style={{ fontSize: 18, fontWeight: '800', marginBottom: 6 }}>📍 {c}</Text><Mut>CERQUITA usa tu ubicación para mostrarte el mapa de tu ciudad y los conductores cercanos. Si viajas a otra ciudad, se actualiza sola.</Mut></View>;
}

// Cupones que los comercios de Cerquita Domicilios ofrecen a pasajeros y conductores de CERQUITA
function StoreCoupons({ role }) {
  const [L, setL] = useState(null), [err, setErr] = useState(false), [seen, setSeen] = useState({});
  useEffect(() => {
    let alive = true;
    fetch(`${DOMI_PROMOS}?para=${role === 'd' ? 'drivers' : 'passengers'}`)
      .then(r => r.json()).then(j => { if (alive) setL(j.promos || []); })
      .catch(() => { if (alive) setErr(true); });
    return () => { alive = false; };
  }, [role]);
  const openDomi = () => Linking.openURL(`market://details?id=${DOMI_APP}`).catch(() => Linking.openURL(`https://play.google.com/store/apps/details?id=${DOMI_APP}`));
  if (err) return <Mut>No pudimos cargar los cupones. Revisa tu internet e intenta de nuevo.</Mut>;
  if (!L) return <ActivityIndicator color={C.d} style={{ marginVertical: 20 }} />;
  if (!L.length) return <Mut>Por ahora no hay cupones de comercios. ¡Vuelve pronto!</Mut>;
  return (
    <View>
      <Mut>Obtén tu cupón y úsalo al pagar tu pedido en la app Cerquita Domicilios.</Mut>
      {L.map(x => (
        <View key={x.code} style={{ borderWidth: 1, borderStyle: 'dashed', borderColor: C.br, borderRadius: 12, padding: 12, marginTop: 10 }}>
          <Text style={{ fontWeight: '700', color: C.fg }}>{x.description}</Text>
          <Mut>{x.store}{x.min_subtotal ? ` · desde compras de ${$c(x.min_subtotal)}` : ''}{x.max_discount ? ` · descuento hasta ${$c(x.max_discount)}` : ''}{x.ends_at ? ` · hasta el ${new Date(x.ends_at).toLocaleDateString('es-CO')}` : ''}</Mut>
          {seen[x.code] ? (
            <View style={{ backgroundColor: '#e8f7ee', borderRadius: 10, padding: 10, marginTop: 8, alignItems: 'center' }}>
              <Text style={{ color: C.d }}>Tu código</Text>
              <Text selectable style={{ fontSize: 22, fontWeight: '800', color: C.d, letterSpacing: 1 }}>{x.code}</Text>
              <Text style={{ color: C.d, fontSize: 12, textAlign: 'center' }}>Escríbelo en «Código de descuento» al pagar en Cerquita Domicilios</Text>
              <View style={[s.row, { marginTop: 8 }]}>
                <Btn t="📤 Compartir" ghost small onPress={() => Share.share({ message: `Cupón ${x.code}: ${x.description} en ${x.store}. Úsalo en la app Cerquita Domicilios.` })} />
                <Btn t="Abrir Cerquita Domicilios" color={C.d} small onPress={openDomi} />
              </View>
            </View>
          ) : <Btn t="Obtener cupón" color={C.d} small onPress={() => setSeen(v => ({ ...v, [x.code]: true }))} style={{ marginTop: 8 }} />}
        </View>
      ))}
    </View>
  );
}

function InfoSheet({ k, onClose, uid, rides, role }) {
  const T_ = { cupones: 'Cupones de comercios', city: 'Ciudad', history: 'Mis viajes', safety: 'Seguridad', contacts: 'Contactos de confianza', help: 'Ayuda y soporte', reclamos: 'Mis reclamos' };
  return (
    <Sheet open={!!k} onClose={onClose} title={T_[k] || ''}>
      {k === 'cupones' && <StoreCoupons role={role} />}
      {k === 'city' && <CityInfo />}
      {k === 'history' && (rides.some(x => ['completed', 'cancelled', 'expired'].includes(x.status)) ? <History rides={rides} /> : <Mut>Aún no tienes viajes terminados.</Mut>)}
      {k === 'safety' && <View>
        <Text style={{ marginBottom: 8 }}>• Antes de subir, revisa que la <Text style={{ fontWeight: '700' }}>placa, el carro y la foto</Text> del conductor coincidan con la app.</Text>
        <Text style={{ marginBottom: 8 }}>• Durante el viaje toca el <Text style={{ fontWeight: '700' }}>escudo 🛡️</Text> del mapa para compartir tu viaje en vivo por WhatsApp o pedir ayuda.</Text>
        <Text style={{ marginBottom: 8 }}>• El botón <Text style={{ fontWeight: '700' }}>Emergencia</Text> avisa al centro de operaciones de CERQUITA con tu ubicación.</Text>
        <Btn t="📞 Llamar a la Policía (123)" color={C.red} onPress={() => Linking.openURL('tel:123')} style={{ marginTop: 8 }} />
      </View>}
      {k === 'contacts' && <Contacts />}
      {k === 'reclamos' && <MyClaims uid={uid} role={role} />}
      {k === 'help' && <View>
        <SupportChat uid={uid} role={role} />
        <View style={{ height: 12 }} />
        <Btn t="💬 Escribir a soporte por WhatsApp" color={C.d} ghost onPress={() => supportWA()} />
        <Mut>WhatsApp de soporte: 321 795 5639</Mut>
        <View style={{ height: 12 }} />
        <Mut>¿Tuviste un problema con un viaje (cobro, trato, seguridad, objeto olvidado)? Déjalo en Menú → Mis reclamos y sigue la respuesta allí.</Mut>
        <Report uid={uid} role={role} />
      </View>}
    </Sheet>
  );
}

// Mapa a pantalla completa para elegir el destino y el precio (como inDrive)
function MapPicker({ open, onClose, start, title = 'Mueve el mapa hasta tu destino', onConfirm, priced, cfg, cat, catCode, from, confirmText }) {
  const [ctr, setCtr] = useState(null), [nm, setNm] = useState(''), [pr, setPr] = useState(null);
  const tm = useRef(null);
  useEffect(() => { if (open && start) { setCtr({ lat: start.lat, lng: start.lng }); setNm(start.name || ''); setPr(null); } }, [open]);
  const moved = reg => {
    const c = { lat: reg.latitude, lng: reg.longitude }; setCtr(c); setNm('Buscando dirección…');
    clearTimeout(tm.current); tm.current = setTimeout(async () => setNm(await nameOf(c.lat, c.lng)), 600);
  };
  const k = priced && from && ctr && cat && hav(from, ctr) > 0.05 ? fareFor(cfg, cat, hav(from, ctr) * 1.3, catCode) : null;
  const price = pr ?? k?.ref ?? 0;
  if (!open || !start) return null;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={{ flex: 1 }}>
          <MapView provider={PROVIDER_GOOGLE} style={{ flex: 1 }} showsUserLocation initialRegion={{ latitude: start.lat, longitude: start.lng, latitudeDelta: .02, longitudeDelta: .02 }} onRegionChangeComplete={moved} />
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: 40, marginBottom: 40 }}>📍</Text>
          </View>
          <T onPress={onClose} style={s.backBtn}><Text style={{ fontSize: 22 }}>←</Text></T>
          <View style={s.addrTop}><Mut>{title}</Mut><Text style={{ fontWeight: '700', fontSize: 15 }} numberOfLines={2}>{nm}</Text></View>
        </View>
        <View style={s.sheet}>
          {priced && k && <>
            <Mut>{k.km} km · ~{k.min} min (aproximado)</Mut>
            <Text style={{ fontWeight: '800', marginTop: 8 }}>¿Cuánto quieres pagar?</Text>
            <View style={[s.row, { marginTop: 6 }]}>
              <Btn t="−" ghost small onPress={() => setPr(Math.max(500, price - 500))} />
              <TextInput style={[s.input, { flex: 1, textAlign: 'center', fontSize: 24, fontWeight: '800', marginBottom: 0 }]} keyboardType="numeric" value={String(price)} onChangeText={t => setPr(Number(t.replace(/[^0-9]/g, '')) || 0)} />
              <Btn t="+" ghost small onPress={() => setPr(price + 500)} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: '#e8f0ff', borderRadius: 12, padding: 10, marginTop: 10 }}>
              <View style={{ flex: 1 }}><Mut>Tarifa recomendada</Mut><Text style={{ fontWeight: '800', fontSize: 18, color: C.p }}>{$c(k.ref)}</Text></View>
              <Btn t="Usar este" small onPress={() => setPr(k.ref)} />
            </View>
            {price > 0 && price < k.ref && <Text style={{ color: C.red, marginTop: 6 }}>⚠️ Tu oferta está por debajo de la recomendada: puede que pocos conductores la acepten.</Text>}
          </>}
          <Btn t={confirmText || (priced ? 'Confirmar destino y precio' : 'Confirmar ubicación')} color={priced ? C.p : C.d} style={{ marginTop: 12 }} onPress={() => { if (!ctr) return; onConfirm({ lat: ctr.lat, lng: ctr.lng, name: nm && nm !== 'Buscando dirección…' ? nm : `${ctr.lat.toFixed(5)}, ${ctr.lng.toFixed(5)}` }, priced && k ? price : null); }} />
        </View>
      </View>
    </Modal>
  );
}

// ===== Historial de viajes y comprobante =====
function History({ rides = [] }) {
  const list = rides.filter(x => ['completed', 'cancelled', 'expired'].includes(x.status)).slice(0, 10);
  if (!list.length) return null;
  const share = x => Share.share({ message: `Comprobante CERQUITA\nFecha: ${new Date(x.created_at).toLocaleString('es-CO')}\nRuta: ${x.origin_name} → ${x.dest_name}\nDistancia: ${x.distance_km} km\nTarifa acordada: ${$c(x.agreed_fare)}\nPago: ${x.payment_method}\nEstado: ${ST[x.status]}` });
  return (
    <Card>
      <Text style={s.h}>Mis viajes</Text>
      {list.map(x => (
        <View key={x.id} style={s.offer}>
          <View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>{x.origin_name} → {x.dest_name}</Text><Mut>{new Date(x.created_at).toLocaleDateString('es-CO')} · {ST[x.status]}</Mut></View>
          <Text style={{ fontWeight: '800', marginHorizontal: 8 }}>{x.agreed_fare ? $c(x.agreed_fare) : '—'}</Text>
          {x.status === 'completed' && <Btn t="Comprobante" ghost small onPress={() => share(x)} />}
        </View>
      ))}
    </Card>
  );
}

// ===== Reportar un problema (quejas y reclamos) =====
const CLAIM_KINDS = { p: ['Cobro', 'Conductor', 'Trato', 'Seguridad', 'Objeto olvidado', 'Otro'], d: ['Pasajero', 'Cobro', 'Trato', 'Seguridad', 'Objeto olvidado', 'Otro'] };
function Report({ uid, rideId, role, rides, startOpen, onSent }) {
  const kinds = CLAIM_KINDS[role === 'd' ? 'd' : 'p'];
  const [open, setOpen] = useState(!!startOpen), [kind, setKind] = useState(kinds[0]), [txt, setTxt] = useState(''), [rid, setRid] = useState(rideId || null);
  const send = async () => {
    if (txt.trim().length < 10) return Alert.alert('CERQUITA', 'Cuéntanos qué pasó (mínimo 10 letras).');
    if (await m(supabase.from('claims').insert({ user_id: uid, ride_id: rideId || rid || null, kind, description: txt.trim() }))) {
      Alert.alert('CERQUITA', 'Recibimos tu caso. Te responderemos en máximo 15 días hábiles. Sigue el estado en Menú → Mis reclamos.'); setTxt(''); setOpen(false); onSent && onSent();
    }
  };
  if (!open) return <T onPress={() => setOpen(true)}><Text style={{ color: C.mut, textAlign: 'center', marginVertical: 10 }}>¿Tuviste un problema? Reportar</Text></T>;
  return (
    <Card>
      <Text style={s.h}>Reportar un problema</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>
        {kinds.map(k => <Chip key={k} t={k} on={kind === k} color={C.p} onPress={() => setKind(k)} />)}
      </ScrollView>
      {!rideId && rides && rides.length > 0 && <View style={{ marginBottom: 10 }}>
        <Mut>¿De cuál viaje? (opcional)</Mut>
        {rides.map(x => <T key={x.id} onPress={() => setRid(rid === x.id ? null : x.id)} style={{ padding: 8, borderRadius: 10, borderWidth: 1, borderColor: rid === x.id ? C.p : C.br, marginTop: 6 }}>
          <Text numberOfLines={1} style={{ fontWeight: rid === x.id ? '700' : '400' }}>{new Date(x.created_at).toLocaleDateString('es-CO')} · {x.origin_name} → {x.dest_name}</Text>
          {x.agreed_fare ? <Mut>Precio acordado {$c(x.agreed_fare)}</Mut> : null}
        </T>)}
      </View>}
      <Input placeholder="Cuéntanos qué pasó" value={txt} onChangeText={setTxt} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} maxLength={500} />
      <View style={s.row}><Btn t="Enviar" small onPress={send} />{!startOpen && <Btn t="Cancelar" ghost small onPress={() => setOpen(false)} />}</View>
    </Card>
  );
}

// ===== Soporte dentro de la app (conversación con CERQUITA) =====
function SupportChat({ uid, role }) {
  const [L, setL] = useState(null), [op, setOp] = useState(null), [M, setM] = useState([]), [txt, setTxt] = useState(''), [nuevo, setNuevo] = useState(false), [topic, setTopic] = useState('Uso de la app'), [busy, setBusy] = useState(false);
  const TOP = role === 'd' ? ['Uso de la app', 'Recargas y saldo', 'Documentos', 'Mi cuenta', 'Otro'] : ['Uso de la app', 'Pagos', 'Mi cuenta', 'Promociones', 'Otro'];
  const ST = { open: 'Esperando respuesta de soporte', pending_user: '💬 Soporte te respondió', resolved: 'Cerrada' };
  const load = async () => { const { data } = await supabase.from('support_tickets').select('id,ticket_no,topic,status,updated_at').eq('user_id', uid).order('updated_at', { ascending: false }).limit(20); setL(data || []); };
  const openT = async id => { setOp(id); const { data } = await supabase.from('support_messages').select('id,body,from_staff,created_at').eq('ticket_id', id).order('created_at'); setM(data || []); };
  useEffect(() => { load(); }, []);
  const send = async () => {
    if (busy || !txt.trim()) return; setBusy(true);
    if (nuevo) { const { data, error } = await supabase.rpc('support_open', { p_topic: topic, p_body: txt }); setBusy(false); if (error) return Alert.alert('CERQUITA', error.message); setTxt(''); setNuevo(false); await load(); openT(data); return; }
    const { error } = await supabase.rpc('support_send', { p_ticket: op, p_body: txt }); setBusy(false); if (error) return Alert.alert('CERQUITA', error.message); setTxt(''); openT(op); load();
  };
  if (!L) return <ActivityIndicator style={{ margin: 20 }} />;
  if (op) return (
    <Card>
      <T onPress={() => { setOp(null); load(); }}><Text style={{ color: C.p, fontWeight: '700', marginBottom: 8 }}>← Mis conversaciones</Text></T>
      {M.map(x => <View key={x.id} style={{ alignSelf: x.from_staff ? 'flex-start' : 'flex-end', maxWidth: '85%', backgroundColor: x.from_staff ? '#e8f0ff' : '#e1f6ea', borderRadius: 12, padding: 9, marginBottom: 6 }}>
        <Text>{x.body}</Text><Text style={{ fontSize: 11, color: C.mut }}>{x.from_staff ? 'Soporte CERQUITA' : 'Tú'} · {new Date(x.created_at).toLocaleString('es-CO', { dateStyle: 'short', timeStyle: 'short' })}</Text>
      </View>)}
      <Input placeholder="Escribe tu mensaje" value={txt} onChangeText={setTxt} multiline style={{ minHeight: 60, textAlignVertical: 'top' }} maxLength={1000} />
      <View style={s.row}><Btn t={busy ? 'Enviando…' : 'Enviar'} small onPress={send} /><Btn t="Actualizar" ghost small onPress={() => openT(op)} /></View>
    </Card>
  );
  return (
    <View>
      {nuevo ? <Card>
        <Text style={s.h}>Escribir a soporte</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>{TOP.map(k => <Chip key={k} t={k} on={topic === k} color={C.p} onPress={() => setTopic(k)} />)}</ScrollView>
        <Input placeholder="¿En qué te ayudamos?" value={txt} onChangeText={setTxt} multiline style={{ minHeight: 80, textAlignVertical: 'top' }} maxLength={1000} />
        <View style={s.row}><Btn t={busy ? 'Enviando…' : 'Enviar'} small onPress={send} /><Btn t="Cancelar" ghost small onPress={() => { setNuevo(false); setTxt(''); }} /></View>
        <Mut>¿Un problema con un viaje (cobro, trato, seguridad)? Usa Menú → Mis reclamos.</Mut>
      </Card> : <Btn t="✉️ Escribir a soporte desde la app" onPress={() => setNuevo(true)} />}
      {L.map(x => <T key={x.id} onPress={() => openT(x.id)} style={{ borderWidth: 1, borderColor: C.br, borderRadius: 12, padding: 10, marginTop: 8 }}>
        <Text style={{ fontWeight: '700' }}>#{x.ticket_no} · {x.topic}</Text>
        <Text style={{ color: x.status === 'pending_user' ? C.d : C.mut, fontWeight: x.status === 'pending_user' ? '700' : '400', fontSize: 13 }}>{ST[x.status]}</Text>
      </T>)}
    </View>
  );
}

// ===== Mis reclamos: estado, respuesta, conformidad y versión de la otra parte =====
function MyClaims({ uid, role }) {
  const [L, setL] = useState(null), [P, setP] = useState([]), [rides, setRides] = useState([]), [nuevo, setNuevo] = useState(false), [ans, setAns] = useState({});
  const ST = { open: ['Recibido', '#a31d28', '#fde4e6'], in_review: ['En revisión', '#8a5d00', '#fff3d6'], resolved: ['Resuelto', '#0b7a3e', '#e1f6ea'] };
  const load = async () => {
    const [a, b] = await Promise.all([
      supabase.from('claims').select('id,case_no,kind,description,status,resolution,coupon_code,created_at,resolved_at,satisfied,feedback_at,due_at').eq('user_id', uid).order('created_at', { ascending: false }).limit(30),
      supabase.rpc('my_party_claims'),
    ]);
    setL(a.data || []); setP((b.data || []).filter(x => x.status !== 'resolved'));
    let q = supabase.from('rides').select('id,origin_name,dest_name,agreed_fare,created_at').in('status', ['completed', 'cancelled']).order('created_at', { ascending: false }).limit(5);
    if (role === 'd') { const { data: dr } = await supabase.from('drivers').select('id').eq('user_id', uid).maybeSingle(); if (!dr) return setRides([]); q = q.eq('driver_id', dr.id); } else q = q.eq('passenger_id', uid);
    const { data: rr } = await q; setRides(rr || []);
  };
  useEffect(() => { load(); }, []);
  const feedback = async (id, ok) => { const { error } = await supabase.rpc('claim_feedback', { p_claim: id, p_ok: ok }); if (error) return Alert.alert('CERQUITA', error.message); if (!ok) Alert.alert('CERQUITA', 'Reabrimos tu caso. Lo revisaremos de nuevo.'); load(); };
  const respond = async id => { const { error } = await supabase.rpc('claim_party_respond', { p_claim: id, p_text: ans[id] || '' }); if (error) return Alert.alert('CERQUITA', error.message); Alert.alert('CERQUITA', 'Recibimos tu versión. Gracias.'); load(); };
  if (!L) return <ActivityIndicator style={{ margin: 20 }} />;
  return (
    <View>
      {P.map(x => <Card key={x.id}>
        <Text style={{ fontWeight: '800' }}>📝 Te pedimos tu versión · caso #{x.case_no}</Text>
        <Mut>Reporte: {x.kind} · “{x.description}”</Mut>
        {x.party_question ? <Text style={{ marginTop: 6 }}>Pregunta de CERQUITA: {x.party_question}</Text> : null}
        {x.party_response ? <Text style={{ marginTop: 6, color: C.d, fontWeight: '700' }}>✓ Ya enviaste tu versión</Text> : <>
          <Input placeholder="Cuéntanos qué pasó" value={ans[x.id] || ''} onChangeText={t => setAns({ ...ans, [x.id]: t })} multiline style={{ minHeight: 70, textAlignVertical: 'top', marginTop: 8 }} maxLength={800} />
          <Btn t="Enviar mi versión" small onPress={() => respond(x.id)} />
        </>}
      </Card>)}
      {nuevo ? <Report uid={uid} role={role} rides={rides} startOpen onSent={() => { setNuevo(false); load(); }} /> : <Btn t="➕ Nuevo reclamo" onPress={() => setNuevo(true)} style={{ marginBottom: 10 }} />}
      {!L.length && <Mut>No tienes reclamos. Si algo sale mal en un viaje, cuéntanos aquí.</Mut>}
      {L.map(x => { const st = ST[x.status] || ST.open; return <Card key={x.id}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
          <Text style={{ fontWeight: '800' }}>Caso #{x.case_no} · {x.kind}</Text>
          <Text style={{ fontSize: 12, fontWeight: '700', color: st[1], backgroundColor: st[2], paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, overflow: 'hidden' }}>{st[0]}</Text>
        </View>
        <Mut>{new Date(x.created_at).toLocaleDateString('es-CO')} · “{x.description}”</Mut>
        {x.status !== 'resolved' && x.due_at ? <Mut>Te responderemos a más tardar el {new Date(x.due_at).toLocaleDateString('es-CO')}.</Mut> : null}
        {x.status === 'resolved' && <View style={{ marginTop: 8, backgroundColor: '#f4f6f8', borderRadius: 10, padding: 10 }}>
          <Text style={{ fontWeight: '700', marginBottom: 4 }}>Respuesta de CERQUITA</Text>
          <Text>{x.resolution}</Text>
          {x.coupon_code ? <View style={{ marginTop: 8 }}><Mut>Tu cupón para el próximo viaje:</Mut><Text selectable style={{ fontSize: 20, fontWeight: '900', color: C.d, letterSpacing: 1 }}>{x.coupon_code}</Text><Mut>Escríbelo en «Código de descuento» al pedir tu viaje.</Mut></View> : null}
          {x.feedback_at ? <Mut>{x.satisfied ? '😊 Nos dijiste que quedaste conforme. ¡Gracias!' : '😞 Reabrimos tu caso.'}</Mut> :
            <View style={{ marginTop: 8 }}><Text style={{ fontWeight: '700' }}>¿Quedaste conforme?</Text><View style={s.row}><Btn t="Sí" small onPress={() => feedback(x.id, true)} /><Btn t="No" ghost small onPress={() => feedback(x.id, false)} /></View></View>}
        </View>}
      </Card>; })}
    </View>
  );
}

// ===== Chat del viaje (solo mientras el viaje está activo) =====
function Chat({ rideId, uid, who }) {
  const [msgs, setMsgs] = useState([]), [txt, setTxt] = useState('');
  const load = useCallback(async () => {
    const d = await q(supabase.from('messages').select('id,sender_id,body,created_at').eq('ride_id', rideId).order('created_at'));
    if (d) setMsgs(d);
  }, [rideId]);
  useEffect(() => {
    load();
    const ch = supabase.channel('chat-' + rideId).on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages', filter: 'ride_id=eq.' + rideId }, load).subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [rideId, load]);
  const send = async () => {
    const b = txt.trim(); if (!b) return;
    setTxt('');
    await m(supabase.from('messages').insert({ ride_id: rideId, sender_id: uid, body: b }));
    load();
  };
  return (
    <Card>
      <Text style={s.h}>💬 Chat con {who}</Text>
      {msgs.length === 0 && <Mut>Escribe un mensaje para coordinar la recogida.</Mut>}
      {msgs.slice(-20).map(x => (
        <View key={x.id} style={{ alignSelf: x.sender_id === uid ? 'flex-end' : 'flex-start', backgroundColor: x.sender_id === uid ? C.p : C.bg, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 8, marginVertical: 3, maxWidth: '80%' }}>
          <Text style={{ color: x.sender_id === uid ? '#fff' : C.fg }}>{x.body}</Text>
        </View>
      ))}
      <View style={[s.row, { marginTop: 8 }]}>
        <Input style={{ flex: 1, marginBottom: 0 }} placeholder="Escribe un mensaje" value={txt} onChangeText={setTxt} onSubmitEditing={send} returnKeyType="send" maxLength={500} />
        <Btn t="Enviar" small onPress={send} />
      </View>
    </Card>
  );
}

// ===== Rutas (con tráfico si hay llave de Google) =====
const decodePoly = str => {
  let i = 0, lat = 0, lng = 0; const out = [];
  while (i < str.length) {
    let b, shift = 0, res = 0;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
    lat += (res & 1) ? ~(res >> 1) : (res >> 1);
    shift = 0; res = 0;
    do { b = str.charCodeAt(i++) - 63; res |= (b & 31) << shift; shift += 5; } while (b >= 32);
    lng += (res & 1) ? ~(res >> 1) : (res >> 1);
    out.push({ latitude: lat / 1e5, longitude: lng / 1e5 });
  }
  return out;
};
function useRoutes(from, to, enabled) {
  const [data, setData] = useState({ routes: [], source: null });
  const [sel, setSel] = useState(0);
  const fromRef = useRef(from); fromRef.current = from;
  const tKey = to ? `${to.lat},${to.lng}` : '';
  const hasFrom = !!from;
  useEffect(() => {
    if (!enabled || !to || !hasFrom) { setData({ routes: [], source: null }); return; }
    let alive = true;
    const load = async () => {
      const f = fromRef.current; if (!f) return;
      const { data: d, error } = await supabase.functions.invoke('route', { body: { from: { lat: f.lat, lng: f.lng }, to: { lat: to.lat, lng: to.lng } } });
      if (!alive || error || !d?.routes) return;
      setData({ routes: d.routes.map(x => ({ ...x, pts: decodePoly(x.polyline) })), source: d.source });
      setSel(v => Math.min(v, d.routes.length - 1));
    };
    load();
    const t = setInterval(load, 45000);
    return () => { alive = false; clearInterval(t); };
  }, [enabled, hasFrom, tKey]);
  return { ...data, sel, setSel };
}
const mins = sec => Math.max(1, Math.round(sec / 60));
const fmtLeft = (iso, now) => { const t = Math.max(0, Math.floor((new Date(iso).getTime() - now) / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };

// Pantalla completa del viaje para el conductor: mapa, rutas, tráfico y acciones
function DriverTrip({ cur, pos, next, uid, payInfo }) {
  const mr = useRef(null);
  const target = cur.status === 'accepted' ? { lat: cur.origin_lat, lng: cur.origin_lng } : cur.status === 'ongoing' ? { lat: cur.dest_lat, lng: cur.dest_lng } : null;
  const rt = useRoutes(pos, target, !!target);
  const rr = rt.routes[rt.sel];
  useEffect(() => { if (rr?.pts?.length) mr.current?.fitToCoordinates(rr.pts, { edgePadding: { top: 80, right: 60, bottom: 60, left: 60 }, animated: true }); }, [cur.status, rt.routes.length, rt.sel]);
  const pay = [].concat(cur.payments || [])[0];
  const openNav = () => target && Linking.openURL(`https://www.google.com/maps/dir/?api=1${pos ? `&origin=${pos.lat},${pos.lng}` : ''}&destination=${target.lat},${target.lng}&travelmode=driving&dir_action=navigate`);
  return (
    <View style={{ flex: 1 }}>
      <MapView ref={mr} provider={PROVIDER_GOOGLE} showsTraffic showsUserLocation style={{ flex: 1 }} initialRegion={{ latitude: cur.origin_lat, longitude: cur.origin_lng, latitudeDelta: .05, longitudeDelta: .05 }}>
        <Marker coordinate={{ latitude: cur.origin_lat, longitude: cur.origin_lng }} pinColor="green" title="Recoger" />
        <Marker coordinate={{ latitude: cur.dest_lat, longitude: cur.dest_lng }} pinColor="red" title="Destino" />
        {rt.routes.map((x, i) => (i === rt.sel ? null : <Polyline key={i} coordinates={x.pts} strokeColor="#9aa5b1" strokeWidth={4} tappable onPress={() => rt.setSel(i)} />))}
        {rr && <Polyline coordinates={rr.pts} strokeColor={C.d} strokeWidth={6} />}
      </MapView>
      <View style={{ backgroundColor: C.card, borderTopLeftRadius: 18, borderTopRightRadius: 18, padding: 14, maxHeight: '58%', borderColor: C.br, borderWidth: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled">
          <Text style={s.h}>{cur.status === 'accepted' ? '🚗 Ve a recoger al pasajero' : cur.status === 'arrived' ? '📍 Esperando al pasajero' : '🚦 Viaje en curso'}</Text>
          <Text>{cur.passenger_name} · {cur.origin_name} → {cur.dest_name} · {cur.distance_km} km</Text>
          {rt.routes.length > 0 && (
            <View style={{ marginTop: 8 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {rt.routes.map((x, i) => <Chip key={i} t={`${i === 0 ? '⚡ ' : ''}${mins(x.duration_traffic_s)} min · ${(x.distance_m / 1000).toFixed(1)} km${x.summary ? ' · ' + x.summary : ''}`} on={rt.sel === i} color={C.d} onPress={() => rt.setSel(i)} />)}
              </ScrollView>
              <Mut>{rt.source === 'google' ? '⚡ = ruta más rápida con el tráfico de ahora. Toca una ruta para elegirla.' : 'Rutas disponibles. Toca una para elegirla. El mapa muestra el tráfico: verde fluido, rojo congestionado.'}</Mut>
            </View>
          )}
          <PickupInfo r={cur} />
          <Text style={{ color: C.d, fontWeight: '700', marginTop: 8 }}>💵 Cobra al pasajero {$c(cur.agreed_fare - (pay?.discount_amount || 0))} ({cur.payment_method})</Text>
          {cur.payment_method === 'transferencia' && <Mut>{payInfo ? `El pasajero verá tu cuenta: ${payInfo}` : 'No tienes cuenta para transferencias guardada: dile por el chat a dónde transferir.'}</Mut>}
          {(pay?.discount_amount || 0) > 0 && <Mut>Usó un descuento: CERQUITA te lo devuelve en tu saldo.</Mut>}
          <Mut>Tarifa acordada {$c(cur.agreed_fare)} (neto {$c(cur.agreed_fare - (pay?.commission_amount || 0))})</Mut>
          {target && <Btn t="🧭 Navegar con Google Maps" ghost small onPress={openNav} style={{ marginTop: 8 }} />}
          <Btn t={{ accepted: 'Confirmar llegada', arrived: 'Iniciar viaje', ongoing: 'Finalizar viaje' }[cur.status]} color={C.d} onPress={() => next(cur.id)} style={{ marginTop: 8, marginBottom: 8 }} />
          <Chat rideId={cur.id} uid={uid} who={cur.passenger_name || 'el pasajero'} />
        </ScrollView>
      </View>
    </View>
  );
}

// Botón «Rechazar» con barra verde que se llena; al llenarse la oferta desaparece de la pantalla
function RejectBtn({ from, to, now, onPress }) {
  const t0 = new Date(from).getTime(), t1 = new Date(to).getTime();
  const p = Math.min(1, Math.max(0, (now - t0) / Math.max(1, t1 - t0)));
  return (
    <T onPress={onPress} style={{ flex: 1, borderWidth: 1, borderColor: C.br, borderRadius: 12, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${p * 100}%`, backgroundColor: 'rgba(18,161,80,0.35)' }} />
      <Text style={{ color: C.fg, fontWeight: '700' }}>✕ Rechazar</Text>
    </T>
  );
}

// ===== Pasajero =====
function Passenger({ uid, cfg, cats, D, refresh }) {
  const [o, setO] = useState(null), [d, setDest] = useState(null), [c, setC] = useState('carro'), [pr, setPr] = useState(null), [pay, setPay] = useState('efectivo'), [busy, setBusy] = useState(false), [oq, setOq] = useState(''), [dq, setDq] = useState(''), [promo, setPromo] = useState(''), [promoMsg, setPromoMsg] = useState(null), [note, setNote] = useState(''), [photo, setPhoto] = useState(null);
  const mr = useRef(null);
  const r = D.ride;
  const [picker, setPicker] = useState(null), [editO, setEditO] = useState(false), [help, setHelp] = useState(false), [shareTo, setShareTo] = useState(false), [warn, setWarn] = useState(null), [suspOpen, setSuspOpen] = useState(false), [arrOpen, setArrOpen] = useState(false);
  const susp = D.susp || {};
  const pSusp = susp.passenger_until && (isForever(susp.passenger_until) || new Date(susp.passenger_until) > new Date());
  useEffect(() => {
    (async () => {
      let lat = 4.7110, lng = -74.0721, ok = false;
      try {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status === 'granted') {
          // Primero la última ubicación conocida (rápida), luego la actual
          const last = await Location.getLastKnownPositionAsync().catch(() => null);
          if (last) { lat = last.coords.latitude; lng = last.coords.longitude; ok = true; setO(v => v || { lat, lng, name: 'Ubicándote…' }); }
          const p = await Promise.race([Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }), new Promise(res => setTimeout(() => res(null), 12000))]).catch(() => null);
          if (p) { lat = p.coords.latitude; lng = p.coords.longitude; ok = true; }
        }
      } catch (e) {}
      const nm = ok ? await nameOf(lat, lng) : 'Sin ubicación';
      setO({ lat, lng, name: nm }); setOq(ok ? nm : '');
      if (!ok) Alert.alert('CERQUITA', 'No pudimos ubicarte. Activa el GPS o escribe tu dirección de recogida.');
    })();
  }, []);
  const centerOn = () => { if (o && !d && !r) mr.current?.animateToRegion({ latitude: o.lat, longitude: o.lng, latitudeDelta: .04, longitudeDelta: .04 }, 400); };
  useEffect(centerOn, [o]);
  useEffect(() => {
    const pad = { top: 60, right: 60, bottom: 60, left: 60 };
    if (r) mr.current?.fitToCoordinates([{ latitude: r.origin_lat, longitude: r.origin_lng }, { latitude: r.dest_lat, longitude: r.dest_lng }], { edgePadding: pad, animated: true });
    else if (o && d) mr.current?.fitToCoordinates([pt(o), pt(d)], { edgePadding: pad, animated: true });
  }, [d, r?.id]);

  const [near, setNear] = useState([]), [counts, setCounts] = useState({});
  useEffect(() => {
    if (!o || r) return;
    let alive = true;
    const load = async () => {
      const { data } = await supabase.rpc('nearby_drivers', { p_lat: o.lat, p_lng: o.lng, p_category: c });
      if (alive && data) setNear(data);
      const cn = await supabase.rpc('nearby_counts', { p_lat: o.lat, p_lng: o.lng });
      if (alive && cn.data) setCounts(Object.fromEntries(cn.data.map(x => [x.category, x.n])));
    };
    load();
    const t = setInterval(load, 10000);
    return () => { alive = false; clearInterval(t); };
  }, [o?.lat, o?.lng, c, r?.id]);

  // Distancia real por la ruta (si no hay, se estima)
  const pre = useRoutes(!r ? o : null, !r ? d : null, !!(o && d && !r));
  const k = (() => {
    if (!o || !d || !cats[c]) return null;
    const rk = pre.routes[0] ? pre.routes[0].distance_m / 1000 : null;
    const km = Math.max(.3, rk ?? hav(o, d) * 1.3), kk = Math.round(km * 10) / 10, cc = cats[c];
    const ref = Math.round(Math.max(cc.min_fare || 0, cfg.base_fare * cc.base_multiplier + kk * cc.per_km) / 500) * 500;
    return { km: kk, min: Math.max(4, Math.ceil(km / (c === 'moto' ? 30 : 24) * 60)), ref, lo: Math.ceil(ref * cfg.min_offer_pct / 100), hi: Math.floor(ref * cfg.max_offer_pct / 100) };
  })();
  const price = pr ?? k?.ref ?? 0;
  // Promoción automática (por día/hora o primer viaje): se calcula sola, sin código
  const [autoP, setAutoP] = useState(null);
  useEffect(() => {
    if (r || !price) { setAutoP(null); return; }
    let alive = true;
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc('best_auto_promo', { p_fare: price, p_cat: c });
      if (alive) setAutoP(data?.ok ? data : null);
    }, 600);
    return () => { alive = false; clearTimeout(t); };
  }, [price, c, r?.id]);

  // Búsqueda de direcciones escritas (geocodificación)
  // Ciudad del pasajero (para completar direcciones escritas sin ciudad)
  const cityRef = useRef('');
  useEffect(() => { if (!o || o.name === 'Sin ubicación' || cityRef.current) return; Location.reverseGeocodeAsync({ latitude: o.lat, longitude: o.lng }).then(([a]) => { cityRef.current = a?.city || a?.subregion || ''; }).catch(() => {}); }, [o?.lat]);
  const nearPt = o && o.name !== 'Sin ubicación' ? o : null;
  const geo = async text => (await searchPlaces(text, nearPt, cityRef.current))[0] || null;
  // Sugerencias mientras el pasajero escribe el destino
  const [sug, setSug] = useState([]), [sugBusy, setSugBusy] = useState(false);
  const typed = useRef(false), sugT = useRef(null);
  useEffect(() => {
    clearTimeout(sugT.current);
    if (!typed.current || dq.trim().length < 4) { setSug([]); return; }
    sugT.current = setTimeout(async () => {
      setSugBusy(true);
      const res = await searchPlaces(dq, nearPt, cityRef.current);
      setSugBusy(false);
      if (typed.current) setSug(res.slice(0, 5));
    }, 900);
    return () => clearTimeout(sugT.current);
  }, [dq]);
  const chooseDest = g => { typed.current = false; setSug([]); setPr(null); setDest(g); setDq(g.name); setPicker('d'); };
  const findO = async () => { if (!oq.trim()) return; const g = await geo(oq); if (!g) return Alert.alert('CERQUITA', 'No encontré esa dirección. Prueba con calle, número y barrio (ej: Calle 50 #45-10, Bello). Si estás en otra ciudad, escribe también su nombre.'); setO(g); setOq(g.name); };
  const findD = async () => {
    if (!dq.trim()) return;
    if (sug.length) return chooseDest(sug[0]);
    setSugBusy(true); const g = await geo(dq); setSugBusy(false);
    if (!g) return Alert.alert('CERQUITA', 'No encontré esa dirección. Prueba con calle, número y barrio, o toca el 📍 rojo y busca el lugar moviendo el mapa.');
    chooseDest(g);
  };
  const myLoc = async () => { try { const p = (await Location.getCurrentPositionAsync({})).coords; const nm = await nameOf(p.latitude, p.longitude); setO({ lat: p.latitude, lng: p.longitude, name: nm }); setOq(nm); } catch (e) { Alert.alert('CERQUITA', 'Activa el GPS y el permiso de ubicación.'); } };

  const PayBox = () => (D.pay ? (
    <View>
      <Mut>Pagas directamente al conductor: {$c(D.pay.amount - D.pay.discount_amount)} · {D.pay.method}</Mut>
      {D.pay.method === 'transferencia' && <Text style={{ fontWeight: '700', color: C.p, marginTop: 4 }}>{D.pd?.pay_info ? `Transfiere a: ${D.pd.pay_info}` : 'Pídele al conductor por el chat a qué cuenta transferir.'}</Text>}
    </View>
  ) : null);
  const pickPhoto = async camera => {
    try {
      const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('CERQUITA', 'Necesito permiso para usar la cámara o tus fotos.');
      const res = camera ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.5 }) : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.5, mediaTypes: ['images'] });
      if (!res.canceled && res.assets?.[0]?.base64) setPhoto({ uri: res.assets[0].uri, b64: res.assets[0].base64 });
    } catch (e) { Alert.alert('CERQUITA', 'No se pudo abrir la cámara o la galería.'); }
  };
  const applyPromo = async () => {
    if (!promo.trim()) return setPromoMsg(null);
    const { data, error } = await supabase.rpc('check_promo', { p_code: promo, p_fare: price });
    if (error) return Alert.alert('CERQUITA', error.message);
    setPromoMsg(data.ok ? { ok: true, t: `✔ Descuento estimado: ${$c(data.discount)} (lo asume CERQUITA)` } : { ok: false, t: data.message });
  };
  const pick = async e => { if (r) return; const { latitude: lat, longitude: lng } = e.nativeEvent.coordinate; setPr(null); typed.current = false; setSug([]); const nm = await nameOf(lat, lng); setDest({ lat, lng, name: nm }); setDq(nm); };
  const request = async () => {
    if (pSusp) return setSuspOpen(true);
    if (!o || o.name === 'Sin ubicación') return Alert.alert('CERQUITA', 'Primero indica tu punto de recogida: activa el GPS o escribe tu dirección y toca Buscar.');
    if (!k) return Alert.alert('CERQUITA', 'Toca el mapa para elegir tu destino.');
    if (price < k.lo || price > k.hi) return Alert.alert('CERQUITA', `Tu oferta debe estar entre ${$c(k.lo)} y ${$c(k.hi)}.`);
    if (!(counts[c] > 0)) {
      const go = await new Promise(res => Alert.alert('Sin conductores cerca', `Ahora no hay conductores conectados de ${cats[c]?.name} cerca de ti. ¿Quieres pedir de todas formas o cambiar de categoría?`, [
        { text: 'Cambiar categoría', style: 'cancel', onPress: () => res(false) },
        { text: 'Pedir igual', onPress: () => res(true) },
      ]));
      if (!go) return;
    }
    setBusy(true);
    let photoPath = null;
    if (photo) {
      photoPath = `${uid}/${Date.now()}.jpg`;
      const up = await supabase.storage.from('ride-photos').upload(photoPath, b64ToBuffer(photo.b64), { contentType: 'image/jpeg' });
      if (up.error) { setBusy(false); return Alert.alert('CERQUITA', 'No se pudo subir la foto: ' + up.error.message); }
    }
    const ins = await supabase.from('rides').insert({ passenger_id: uid, category: c, origin_name: o.name, origin_lat: o.lat, origin_lng: o.lng, dest_name: d.name, dest_lat: d.lat, dest_lng: d.lng, offered_fare: price, payment_method: pay, promo_code: promo.trim() || null, pickup_note: note.trim() || null, pickup_photo_path: photoPath, route_km: pre.routes[0] ? k.km : null });
    const ok = !ins.error;
    if (ins.error) {
      if ((ins.error.message || '').includes('suspendida')) { await refresh(); setSuspOpen(true); }
      else Alert.alert('CERQUITA', ins.error.message);
    }
    setBusy(false); if (ok) { setPr(null); setDest(null); setPromo(''); setPromoMsg(null); setNote(''); setPhoto(null); refresh(); }
  };
  const rejectOffer = async id => { const { error } = await supabase.rpc('reject_offer', { p_offer: id }); if (error) Alert.alert('CERQUITA', error.message); refresh(); };
  const accept = async id => { const { error } = await supabase.rpc('accept_offer', { p_offer: id }); if (error) Alert.alert('CERQUITA', 'La oferta ya no está disponible.'); refresh(); };
  const cancel = async id => {
    const had = !!r?.driver_id;
    const { error } = await supabase.rpc('cancel_ride', { p_ride: id });
    if (error) Alert.alert('CERQUITA', error.message);
    else if (had) { const { data: n } = await supabase.rpc('my_cancel_count'); if (n >= 3) setWarn(n); }
    refresh();
  };
  const askCancel = id => Alert.alert('Cancelar viaje', 'Tu conductor ya va en camino. Si cancelas muchas veces tu cuenta puede ser suspendida. ¿Cancelar de todas formas?', [{ text: 'No', style: 'cancel' }, { text: 'Sí, cancelar', style: 'destructive', onPress: () => cancel(id) }]);
  const rate = async n => { if (D.pd && await m(supabase.from('ratings').insert({ ride_id: r.id, from_user: uid, to_user: D.pd.user_id, stars: n }))) refresh(); };
  const sos = async () => { if (await m(supabase.from('sos_alerts').insert({ ride_id: r?.id, user_id: uid, lat: o?.lat, lng: o?.lng }))) Alert.alert('CERQUITA', 'Alerta enviada al centro de operaciones.'); };

  const veh = D.pd?.vehicles?.[0];
  // Posición del conductor en tiempo real (sin esperar a que se refresque la pantalla)
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (r?.status !== 'searching') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [r?.status]);
  const offersAll = D.offers || [];
  const liveOffers = offersAll.filter(f => new Date(f.expires_at).getTime() > now);
  const nOffers = useRef(0);
  useEffect(() => {
    const n = r?.status === 'searching' ? offersAll.length : 0;
    if (n > nOffers.current) Vibration.vibrate([0, 300, 150, 300]);
    nOffers.current = n;
  }, [offersAll.length, r?.status]);
  const [live, setLive] = useState(null);
  useEffect(() => {
    setLive(null);
    const did = r?.driver_id;
    if (!did || !['accepted', 'arrived', 'ongoing'].includes(r.status)) return;
    const ch = supabase.channel('trk-' + did)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'driver_locations', filter: 'driver_id=eq.' + did }, p => { if (p.new?.lat) setLive({ lat: p.new.lat, lng: p.new.lng }); })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [r?.driver_id, r?.status]);
  const drvPos = live || D.loc;
  const target = r && ['accepted', 'arrived'].includes(r.status) ? { lat: r.origin_lat, lng: r.origin_lng } : r && r.status === 'ongoing' ? { lat: r.dest_lat, lng: r.dest_lng } : null;
  const rt = useRoutes(drvPos, target, !!target && r?.status !== 'arrived');
  useEffect(() => {
    const rr = rt.routes[rt.sel];
    if (r && rr?.pts?.length) mr.current?.fitToCoordinates(rr.pts, { edgePadding: { top: 70, right: 70, bottom: 70, left: 70 }, animated: true });
  }, [r?.status, rt.routes.length]);
  const shareTrip = async contact => {
    let link = '';
    const { data: tok, error } = await supabase.rpc('create_ride_share', { p_ride: r.id });
    if (!error && tok) link = WEB + 'seguimiento.html?t=' + tok;
    const at = D.loc || o;
    const msg = `Voy en un viaje CERQUITA con ${D.pd?.display_name || 'mi conductor'} (${veh?.model || ''} ${veh?.color || ''}, placa ${veh?.plate || ''}).\nRuta: ${r.origin_name} → ${r.dest_name}.\n${link ? `Sígueme en vivo: ${link}` : at ? `Ubicación: https://www.google.com/maps?q=${at.lat},${at.lng}` : ''}`;
    setShareTo(false); setHelp(false);
    if (contact === 'other') return Share.share({ message: msg });
    const url = `https://wa.me/${contact ? waPhone(contact.phone) : ''}?text=${encodeURIComponent(msg)}`;
    Linking.openURL(url).catch(() => Share.share({ message: msg }));
  };
  // Llegada del conductor: ventana con vibración y espera gratis de 5 minutos
  const arrKey = useRef(null);
  useEffect(() => {
    if (r?.status === 'arrived' && arrKey.current !== r.id) { arrKey.current = r.id; setArrOpen(true); Vibration.vibrate([0, 600, 250, 600, 250, 600]); }
    if (r?.status !== 'arrived') setArrOpen(false);
  }, [r?.status, r?.id]);
  const [tick, setTick] = useState(Date.now());
  useEffect(() => { if (r?.status !== 'arrived') return; const t = setInterval(() => setTick(Date.now()), 1000); return () => clearInterval(t); }, [r?.status]);
  const waitEnd = r?.arrived_at ? new Date(r.arrived_at).getTime() + 5 * 60000 : null;
  // Tiempo de llegada en vivo (si no hay ruta, se estima con la distancia)
  const rr0 = rt.routes[rt.sel];
  const eta = target && drvPos ? (rr0 ? { min: mins(rr0.duration_traffic_s), km: rr0.distance_m / 1000 } : (() => { const km = hav(drvPos, target) * 1.3; return { min: Math.max(1, Math.ceil(km / (r?.category === 'moto' ? 30 : 24) * 60)), km }; })()) : null;
  const A = r ? { lat: r.origin_lat, lng: r.origin_lng } : o, B = r ? { lat: r.dest_lat, lng: r.dest_lng } : d;
  return (
    <View style={{ flex: 1 }}>
      <View>
      <MapView ref={mr} key={o ? 'm1' : 'm0'} provider={PROVIDER_GOOGLE} showsTraffic style={{ height: r ? 360 : 280 }} showsUserLocation onPress={pick} onMapReady={centerOn} initialRegion={{ latitude: o?.lat ?? 4.7110, longitude: o?.lng ?? -74.0721, latitudeDelta: o ? .04 : .06, longitudeDelta: o ? .04 : .06 }}>
        {A && <Marker coordinate={pt(A)} pinColor="green" title="Origen" />}
        {B && <Marker coordinate={pt(B)} pinColor="red" title="Destino" />}
        {A && B && !r && <Polyline coordinates={[pt(A), pt(B)]} strokeColor={C.p} strokeWidth={3} />}
        {rt.routes[rt.sel] && <Polyline coordinates={rt.routes[rt.sel].pts} strokeColor={C.p} strokeWidth={5} />}
        {drvPos && <Marker coordinate={pt(drvPos)} title="Tu conductor"><Text style={{ fontSize: 28 }}>🚕</Text></Marker>}
        {!r && near.map((x, i) => <Marker key={i} coordinate={pt(x)} title="Conductor cercano"><Text style={{ fontSize: 22 }}>🚕</Text></Marker>)}
      </MapView>
      {r && ['accepted', 'ongoing'].includes(r.status) && eta && (
        <View style={s.etaBox}><Text style={{ color: '#fff', fontWeight: '800', fontSize: 17 }}>{r.status === 'ongoing' ? 'Llegas en' : 'Llega en'} {eta.min} min</Text><Text style={{ color: '#dce8ff', fontSize: 13 }}>a {eta.km.toFixed(1)} km{r.status === 'accepted' ? ' de ti' : ' del destino'}</Text></View>
      )}
      {r && r.status === 'arrived' && <View style={[s.etaBox, { backgroundColor: C.d }]}><Text style={{ color: '#fff', fontWeight: '800', fontSize: 17 }}>Tu conductor llegó</Text></View>}
      {r && ['accepted', 'arrived', 'ongoing'].includes(r.status) && <T onPress={() => setHelp(true)} style={s.shield} accessibilityLabel="Ayuda durante el viaje"><Text style={{ fontSize: 24 }}>🛡️</Text></T>}
      </View>
      <ScrollView contentContainerStyle={{ padding: 12 }}>
        {!r && (
          <Card>
            {pSusp && <T onPress={() => setSuspOpen(true)} style={{ backgroundColor: '#fdecee', borderRadius: 12, padding: 10, marginBottom: 10 }}><Text style={{ color: C.red, fontWeight: '700' }}>⛔ Cuenta suspendida {untilTxt(susp.passenger_until)}. Toca para ver detalles.</Text></T>}
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 10 }}>
              <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: C.d, marginRight: 10 }} />
              <View style={{ flex: 1 }}><Mut>Estás aquí</Mut><Text style={{ fontWeight: '700', color: C.fg }} numberOfLines={2}>{o?.name || 'Ubicándote…'}</Text></View>
              <T onPress={() => setEditO(v => !v)}><Text style={{ color: C.p, fontWeight: '700' }}>{editO ? 'Listo' : 'Cambiar'}</Text></T>
            </View>
            {editO && <>
              <View style={[s.row, { marginBottom: 8 }]}>
                <Input style={{ flex: 1, marginBottom: 0 }} placeholder="¿Dónde te recogemos?" value={oq} onChangeText={setOq} onSubmitEditing={findO} returnKeyType="search" />
                <Btn t="Buscar" small onPress={findO} />
              </View>
              <View style={[s.row, { marginBottom: 8 }]}>
                <T onPress={myLoc}><Text style={{ color: C.p, marginRight: 16 }}>📍 Usar mi ubicación actual</Text></T>
                <T onPress={() => o && setPicker('o')}><Text style={{ color: C.p }}>🗺️ Elegir en el mapa</Text></T>
              </View>
            </>}
            <Text style={[s.h, { marginTop: 4 }]}>¿A dónde y por cuánto?</Text>
            <View style={[s.input, { flexDirection: 'row', alignItems: 'center', paddingVertical: 0, paddingRight: 4 }]}>
              <TextInput style={{ flex: 1, paddingVertical: 12, fontSize: 16, color: C.fg }} placeholderTextColor={C.mut} placeholder="¿A dónde vas? Escribe dirección o lugar" value={dq} onChangeText={t => { typed.current = true; setDq(t); if (d) setDest(null); }} onSubmitEditing={findD} returnKeyType="search" />
              {sugBusy ? <ActivityIndicator color={C.p} style={{ marginHorizontal: 8 }} /> : dq.trim().length > 0 && !d && <T onPress={findD} style={{ padding: 8 }}><Text style={{ color: C.p, fontWeight: '700' }}>Buscar</Text></T>}
              <T onPress={() => o ? setPicker('d') : Alert.alert('CERQUITA', 'Primero necesitamos tu ubicación de recogida.')} style={{ backgroundColor: '#fdecee', borderRadius: 10, padding: 8 }} accessibilityLabel="Elegir destino en el mapa"><Text style={{ fontSize: 20 }}>📍</Text></T>
            </View>
            {sug.length > 0 && <View style={{ borderWidth: 1, borderColor: C.br, borderRadius: 10, marginTop: -6, marginBottom: 8, backgroundColor: C.card }}>
              {sug.map((g, i) => <T key={i} onPress={() => chooseDest(g)} style={{ flexDirection: 'row', alignItems: 'center', padding: 10, borderTopWidth: i ? 1 : 0, borderTopColor: '#eef1f4' }}><Text style={{ fontSize: 16, marginRight: 8 }}>📍</Text><Text style={{ flex: 1, color: C.fg }} numberOfLines={2}>{g.name}</Text></T>)}
            </View>}
            <Mut>Escribe la dirección y elige una sugerencia, o toca el 📍 rojo para buscarla en el mapa. Luego confirmas el punto y pones tu precio.</Mut>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 10 }}>
              {Object.values(cats).map(x => <Chip key={x.code} t={`${x.name.replace('CERQUITA ', '')} · ${counts[x.code] || 0}`} on={c === x.code} color={C.p} onPress={() => { setC(x.code); setPr(null); }} />)}
            </ScrollView>
            <Mut>{near.length ? `🚕 ${near.length} conductor(es) cerca de ti` : 'Aún no hay conductores conectados cerca de ti'}</Mut>
            {k && <>
              <View style={{ backgroundColor: C.bg, borderRadius: 12, padding: 10, marginVertical: 8 }}>
                <Mut>{k.km} km · ~{k.min} min</Mut>
                <Text style={{ fontWeight: '800', fontSize: 16, color: C.fg }}>Tarifa recomendada: {$c(k.ref)}</Text>
                <Mut>Es solo una sugerencia basada en la ruta. Tú decides cuánto ofrecer; los conductores aceptan tu precio o te envían una contraoferta.</Mut>
              </View>
              <Mut>¿Cuánto quieres pagar?</Mut>
              <View style={s.row}>
                <Btn t="−" ghost small onPress={() => setPr(Math.max(500, price - 500))} />
                <TextInput style={[s.input, { flex: 1, textAlign: 'center', fontSize: 24, fontWeight: '800', marginBottom: 0 }]} keyboardType="numeric" value={String(price)} onChangeText={t => setPr(Number(t.replace(/[^0-9]/g, '')) || 0)} />
                <Btn t="+" ghost small onPress={() => setPr(price + 500)} />
              </View>
              {price > 0 && price < k.ref && <Text style={{ color: C.red, marginTop: 6 }}>Tu oferta está por debajo de la recomendada: puede que pocos conductores la acepten.</Text>}
              <Text style={{ color: C.mut, fontSize: 12, marginTop: 6, marginBottom: 6 }}>Los peajes y las tasas de aeropuerto no están incluidos: se pagan aparte. Una vez aceptes al conductor y la tarifa, no se pueden cambiar durante el viaje.</Text>
            </>}
            <View style={{ flexDirection: 'row', marginBottom: 10 }}>
              {[['efectivo', 'Efectivo'], ['transferencia', 'Transferencia (Nequi, Daviplata…)']].map(([v, l]) => <Chip key={v} t={l} on={pay === v} color={C.p} onPress={() => setPay(v)} />)}
            </View>
            {pay === 'transferencia' && <Mut>Pagas directo al conductor. Cuando aceptes su oferta verás a qué cuenta transferir.</Mut>}
            <Mut>¿Tu dirección no tiene nomenclatura? Ayuda al conductor a encontrarte:</Mut>
            <Input placeholder="Punto de referencia (ej: casa azul frente a la tienda)" value={note} onChangeText={setNote} maxLength={200} style={{ marginTop: 6 }} />
            {photo ? (
              <View style={{ marginBottom: 10 }}>
                <Image source={{ uri: photo.uri }} style={{ height: 160, borderRadius: 10 }} />
                <Btn t="Quitar foto" ghost small onPress={() => setPhoto(null)} style={{ marginTop: 6 }} />
              </View>
            ) : (
              <View style={[s.row, { marginBottom: 10 }]}><Btn t="📷 Foto de la entrada" ghost small onPress={() => pickPhoto(true)} /><Btn t="🖼️ Galería" ghost small onPress={() => pickPhoto(false)} /></View>
            )}
            <View style={[s.row, { marginBottom: 6 }]}>
              <Input style={{ flex: 1, marginBottom: 0 }} placeholder="Código de descuento (opcional)" value={promo} onChangeText={t => { setPromo(t); setPromoMsg(null); }} autoCapitalize="characters" />
              <Btn t="Aplicar" ghost small onPress={applyPromo} />
            </View>
            {promoMsg && <Text style={{ color: promoMsg.ok ? C.d : C.red, marginBottom: 8 }}>{promoMsg.t}</Text>}
            {!promo.trim() && autoP && (
              <View style={{ backgroundColor: '#e8f7ee', borderRadius: 10, padding: 10, marginBottom: 8 }}>
                <Text style={{ color: C.d, fontWeight: '700' }}>🎁 {autoP.description || 'Promoción CERQUITA'}</Text>
                <Text style={{ color: C.d }}>Te descontamos {$c(autoP.discount)} automáticamente: pagas {$c(Math.max(0, price - autoP.discount))} (lo asume CERQUITA).</Text>
              </View>
            )}
            <Btn t={busy ? 'Enviando…' : 'Proponer mi precio'} onPress={request} />
          </Card>
        )}
        {r && r.status === 'searching' && (
          <Card>
            <View style={s.row}>
              <ActivityIndicator color={C.p} />
              <Text style={[s.h, { flex: 1, marginBottom: 0, marginLeft: 8 }]}>Buscando conductores…</Text>
              <Text style={{ color: C.mut }}>⏳ {fmtLeft(r.expires_at, now)}</Text>
            </View>
            <Text style={{ marginTop: 8, color: C.fg }}>👀 <Text style={{ fontWeight: '800' }}>{D.seen || 0}</Text> {D.seen === 1 ? 'conductor está viendo' : 'conductores están viendo'} tu solicitud · avisamos a {r.notified_count || 0} cercanos</Text>
            <Mut>Tu precio {$c(r.offered_fare)} · referencia {$c(r.reference_fare)}</Mut>
            <Text style={[s.h, { marginTop: 12 }]}>Ofertas ({liveOffers.length}/{cfg.max_offers})</Text>
            {liveOffers.length === 0 && <Text style={{ color: C.mut }}>Aún nadie ha ofertado. Te avisamos apenas llegue la primera.</Text>}
            {[...liveOffers].sort((a, b) => a.price - b.price).map(f => {
              const diff = f.price - r.offered_fare;
              return (
                <View key={f.id} style={{ borderTopWidth: 1, borderTopColor: C.br, paddingTop: 10, marginTop: 10 }}>
                  <View style={s.row}>
                    <Avatar driverId={f.driver_id} name={f.drivers?.display_name} size={50} />
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={{ fontWeight: '700', fontSize: 16 }}>{f.drivers?.display_name} ★ {f.drivers?.rating_avg}</Text>
                      <Text style={{ color: C.fg, fontSize: 13 }}>{f.drivers?.vehicles?.[0]?.model}{f.drivers?.vehicles?.[0]?.color ? ' · ' + f.drivers.vehicles[0].color.trim() : ''}</Text>
                      {!!f.drivers?.vehicles?.[0]?.plate && <View style={[s.plate, { alignSelf: 'flex-start', marginVertical: 3, paddingVertical: 1 }]}><Text style={{ fontWeight: '800', fontSize: 13, letterSpacing: 1 }}>{f.drivers.vehicles[0].plate}</Text></View>}
                      {f.eta_minutes != null && <Text style={{ color: C.p, fontWeight: '700', fontSize: 13 }}>Llega en {f.eta_minutes} min</Text>}
                      <Text style={{ fontSize: 12, color: r.payment_method === 'transferencia' && !f.drivers?.pay_info ? C.red : C.mut }}>{f.drivers?.pay_info ? '💳 Recibe transferencias' : r.payment_method === 'transferencia' ? '⚠️ No tiene cuenta para transferencias' : 'Cobra en efectivo'}</Text>
                    </View>
                    <View style={{ alignItems: 'flex-end' }}>
                      <Text style={{ fontWeight: '800', fontSize: 20 }}>{$c(f.price)}</Text>
                      <Text style={{ color: diff > 0 ? C.red : C.d, fontSize: 12 }}>{diff === 0 ? 'Tu precio' : `${diff > 0 ? '+' : '−'}${$c(Math.abs(diff))} vs tu oferta`}</Text>
                    </View>
                  </View>
                  <View style={[s.row, { marginTop: 8 }]}>
                    <Btn t="✓ Aceptar" color={C.d} small onPress={() => accept(f.id)} style={{ flex: 1 }} />
                    <RejectBtn from={f.created_at} to={f.expires_at} now={now} onPress={() => rejectOffer(f.id)} />
                  </View>
                </View>
              );
            })}
            <Btn t="Cancelar solicitud" ghost small onPress={() => cancel(r.id)} style={{ marginTop: 14 }} />
          </Card>
        )}
        {r && r.status === 'completed' && (
          <Card>
            <Text style={s.h}>Llegaste a tu destino</Text>
            <Text>Total a pagar: {$c(r.agreed_fare - (D.pay?.discount_amount || 0))} · {r.payment_method}{D.pay?.discount_amount > 0 ? ` (descuento ${$c(D.pay.discount_amount)})` : ''}</Text>
            {PayBox()}
            <Mut>Califica a {D.pd?.display_name}</Mut>
            <View style={{ flexDirection: 'row', marginTop: 8 }}>{[1, 2, 3, 4, 5].map(n => <Chip key={n} t={`${n} ★`} color={C.p} onPress={() => rate(n)} />)}</View>
          </Card>
        )}
        {r && ['accepted', 'arrived', 'ongoing'].includes(r.status) && (
          <Card>
            <Text style={s.h}>{ST[r.status]}</Text>
            {rt.routes[rt.sel] && <Text style={{ fontWeight: '700', color: C.p }}>⏱️ {r.status === 'ongoing' ? 'Llegas' : 'Tu conductor llega'} en ~{mins(rt.routes[rt.sel].duration_traffic_s)} min · {(rt.routes[rt.sel].distance_m / 1000).toFixed(1)} km</Text>}
            <View style={[s.row, { marginVertical: 8 }]}>
              <Avatar driverId={r.driver_id} name={D.pd?.display_name} size={56} />
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={{ fontWeight: '800', fontSize: 16 }}>{D.pd?.display_name} ★ {D.pd?.rating_avg}</Text>
                <Mut>{veh?.model}{veh?.color ? ' · ' + veh.color : ''}</Mut>
              </View>
              {veh?.plate ? <View style={s.plate}><Text style={{ fontWeight: '800', fontSize: 15, letterSpacing: 1 }}>{veh.plate}</Text></View> : null}
            </View>
            <Mut>Tarifa acordada {$c(r.agreed_fare)} · {r.payment_method}. Peajes y tasas aparte; la tarifa no cambia durante el viaje.</Mut>
            {D.pay?.discount_amount > 0 && <Text style={{ color: C.d, fontWeight: '700' }}>Descuento −{$c(D.pay.discount_amount)} · Pagas {$c(D.pay.amount - D.pay.discount_amount)}</Text>}
            {PayBox()}
            <View style={[s.row, { marginTop: 10 }]}>
              <Btn t="🆘 Emergencia" color={C.red} small onPress={sos} />
              <Btn t="📤 Compartir viaje" ghost small onPress={() => setShareTo(true)} />
              {r.status === 'accepted' && <Btn t="Cancelar" ghost small onPress={() => askCancel(r.id)} />}
            </View>
          </Card>
        )}
        {r && ['accepted', 'arrived', 'ongoing'].includes(r.status) && <Chat rideId={r.id} uid={uid} who={D.pd?.display_name || 'tu conductor'} />}
        <Report uid={uid} rideId={r?.id} role="p" />
      </ScrollView>
      <MapPicker open={picker === 'd'} onClose={() => setPicker(null)} start={d || o} priced from={o} cfg={cfg} cat={cats[c]} catCode={c}
        onConfirm={(g, p) => { setDest(g); setDq(g.name); setPr(p); setPicker(null); }} />
      <MapPicker open={picker === 'o'} onClose={() => setPicker(null)} start={o} title="Mueve el mapa hasta donde te recogen"
        onConfirm={g => { setO(g); setOq(g.name); setPr(null); setPicker(null); setEditO(false); }} confirmText="Confirmar punto de recogida" />
      <Sheet open={help} onClose={() => setHelp(false)} title="Ayuda durante el viaje">
        {r && <View style={[s.row, { marginBottom: 12 }]}>
          <Avatar driverId={r.driver_id} name={D.pd?.display_name} size={48} />
          <View style={{ flex: 1, marginLeft: 10 }}><Text style={{ fontWeight: '800' }}>{D.pd?.display_name}</Text><Mut>{veh?.model} {veh?.color || ''} · {veh?.plate}</Mut></View>
        </View>}
        <T style={s.mItem} onPress={() => { setHelp(false); setTimeout(() => setShareTo(true), 300); }}><Text style={{ fontSize: 20, width: 34 }}>📤</Text><View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>Compartir mi viaje</Text><Mut>Envía un enlace para que te sigan en vivo</Mut></View></T>
        <T style={s.mItem} onPress={() => { setHelp(false); sos(); }}><Text style={{ fontSize: 20, width: 34 }}>🆘</Text><View style={{ flex: 1 }}><Text style={{ fontWeight: '700', color: C.red }}>Emergencia</Text><Mut>Avisa al centro de operaciones de CERQUITA</Mut></View></T>
        <T style={s.mItem} onPress={() => Linking.openURL('tel:123')}><Text style={{ fontSize: 20, width: 34 }}>📞</Text><View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>Llamar al 123</Text><Mut>Línea de emergencias de Colombia</Mut></View></T>
      </Sheet>
      <Sheet open={shareTo} onClose={() => setShareTo(false)} title="Compartir mi viaje">
        <Mut>Quien reciba el enlace verá en vivo dónde va el carro, el conductor y la placa. El enlace deja de funcionar cuando termina el viaje.</Mut>
        <View style={{ height: 10 }} />
        <Contacts onPick={x => shareTrip(x)} />
        <Btn t="WhatsApp (elegir chat)" color={C.d} onPress={() => shareTrip(null)} style={{ marginTop: 12 }} />
        <Btn t="Otro…" ghost onPress={() => shareTrip('other')} style={{ marginTop: 8 }} />
      </Sheet>
      <Popup open={arrOpen} onClose={() => setArrOpen(false)} icon="🚕" iconBg="#e7f6ed" title="Tu conductor llegó" btn="Ya voy" color={C.d}>
        <Text style={{ textAlign: 'center', color: C.fg }}>{D.pd?.display_name || 'Tu conductor'} te espera en el punto de recogida.</Text>
        {veh && <Text style={{ textAlign: 'center', marginTop: 6 }}>{veh.model} {veh.color || ''} · <Text style={{ fontWeight: '800' }}>{veh.plate}</Text></Text>}
        {waitEnd && <View style={{ backgroundColor: C.bg, borderRadius: 12, padding: 10, marginTop: 12, alignItems: 'center' }}>
          <Mut>Espera gratis</Mut>
          <Text style={{ fontSize: 28, fontWeight: '800', color: waitEnd > tick ? C.fg : C.red }}>{fmtLeft(new Date(waitEnd).toISOString(), tick)}</Text>
        </View>}
      </Popup>
      <Popup open={!!warn} onClose={() => setWarn(null)} icon="⚠️" iconBg="#fff4e0" title={warn >= 4 ? 'Revisaremos tu cuenta' : 'Cuidado con las cancelaciones'} color="#d98200">
        <Text style={{ textAlign: 'center', color: C.fg }}>Has cancelado <Text style={{ fontWeight: '800' }}>{warn} viajes</Text> con conductor asignado en los últimos 30 días.</Text>
        <Text style={{ textAlign: 'center', color: C.mut, marginTop: 8 }}>{warn >= 4 ? 'Avisamos al equipo de CERQUITA. Tu cuenta puede ser suspendida temporalmente.' : 'Si vuelves a cancelar, tu cuenta podría ser suspendida. Los conductores pierden tiempo y dinero cuando se cancela un viaje.'}</Text>
      </Popup>
      <Popup open={suspOpen} onClose={() => setSuspOpen(false)} icon="⛔" iconBg="#fdecee" title="Cuenta suspendida" color={C.red}>
        <Text style={{ textAlign: 'center', color: C.fg }}>No puedes pedir viajes {untilTxt(susp.passenger_until)}.</Text>
        {!!leftTxt(susp.passenger_until) && <Text style={{ textAlign: 'center', fontWeight: '800', fontSize: 18, marginTop: 8 }}>{leftTxt(susp.passenger_until)}</Text>}
        {!!susp.passenger_reason && <Text style={{ textAlign: 'center', color: C.mut, marginTop: 8 }}>Motivo: {susp.passenger_reason}</Text>}
        <Text style={{ textAlign: 'center', color: C.mut, marginTop: 8 }}>Si crees que es un error, escríbenos a soporte.</Text>
        <Btn t="💬 Escribir a soporte por WhatsApp" color={C.d} ghost onPress={() => supportWA('Hola, mi cuenta de pasajero en CERQUITA aparece suspendida y quiero revisar mi caso.')} style={{ marginTop: 12 }} />
      </Popup>
    </View>
  );
}

// ===== Documentos del conductor (fotos a almacenamiento privado) =====
const DOC_TYPES = { foto: 'Foto del conductor', cedula: 'Cédula', licencia: 'Licencia de conducción', soat: 'SOAT', tecnomecanica: 'Tecnomecánica', tarjeta_propiedad: 'Tarjeta de propiedad (matrícula)' };
const REQUIRED = Object.keys(DOC_TYPES);
const PLATE_DOCS = ['soat', 'tecnomecanica', 'tarjeta_propiedad'];
const normPlate = t => String(t || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function Docs({ drv, docs = [], refresh }) {
  const [sel, setSel] = useState('foto'), [busy, setBusy] = useState(false);
  const fails = useRef({});
  const plate = normPlate(drv.vehicles?.[0]?.plate);
  const label = { pending: 'Enviado ✔', approved: 'Aprobado ✅', rejected: 'Rechazado ❌' };
  const last = t => [...docs].reverse().find(d => d.doc_type === t);
  const missing = REQUIRED.filter(t => !last(t));
  const pick = async camera => {
    try {
      const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('CERQUITA', 'Necesito permiso para usar la cámara o tus fotos.');
      const res = camera ? await ImagePicker.launchCameraAsync({ base64: true, quality: 0.7 }) : await ImagePicker.launchImageLibraryAsync({ base64: true, quality: 0.7, mediaTypes: ['images'] });
      if (res.canceled || !res.assets?.[0]?.base64) return;
      setBusy(true);
      let detected = null;
      if (PLATE_DOCS.includes(sel)) {
        let lines = [];
        try { if (isSupported) lines = await extractTextFromImage(res.assets[0].uri); } catch (e) {}
        const flat = lines.join(' ').toUpperCase();
        const cand = (flat.match(/[A-Z]{3}[\s-]?\d{2}[A-Z0-9]/g) || [])[0];
        if (plate && normPlate(flat).includes(plate)) detected = plate;
        else {
          detected = cand ? normPlate(cand) : null;
          fails.current[sel] = (fails.current[sel] || 0) + 1;
          if (fails.current[sel] < 2) { setBusy(false); return Alert.alert('No encontramos la placa', `No vimos la placa ${plate} en este documento. Toma la foto de nuevo: más cerca, con buena luz y sin reflejos.`); }
          Alert.alert('Revisión manual', 'No pudimos leer la placa. El documento se enviará para revisión manual y la aprobación puede demorar.');
        }
      }
      const bin = globalThis.atob(res.assets[0].base64), bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const path = `${drv.user_id}/${sel}-${Date.now()}.jpg`;
      const up = await supabase.storage.from('driver-docs').upload(path, bytes.buffer, { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      if (await m(supabase.from('driver_documents').insert({ driver_id: drv.id, doc_type: sel, storage_path: path, detected_plate: detected }))) Alert.alert('CERQUITA', `${DOC_TYPES[sel]} enviado${PLATE_DOCS.includes(sel) && detected === plate ? ' ✔ La placa coincide.' : '.'}`);
      refresh();
    } catch (e) { Alert.alert('CERQUITA', e.message || 'No se pudo subir la foto.'); }
    setBusy(false);
  };
  const submit = async () => {
    if (missing.length) return Alert.alert('Faltan documentos', missing.map(t => '• ' + DOC_TYPES[t]).join('\n'));
    const { error } = await supabase.rpc('submit_driver_application');
    if (error) return Alert.alert('CERQUITA', error.message);
    Alert.alert('CERQUITA', 'Solicitud enviada. Un administrador la revisará y te avisaremos.');
    refresh();
  };
  return (
    <Card>
      <Text style={s.h}>Mi solicitud de conductor</Text>
      <Mut>La foto y todos los documentos son obligatorios. La placa {plate || ''} debe coincidir en el SOAT, la tecnomecánica y la tarjeta de propiedad.</Mut>
      {REQUIRED.map(k => {
        const d = last(k);
        const plateOk = d && PLATE_DOCS.includes(k) ? normPlate(d.detected_plate) === plate : null;
        return (
          <View key={k} style={[s.row, { paddingVertical: 4 }]}>
            <Text style={{ flex: 1 }}>{DOC_TYPES[k]}</Text>
            <Text style={{ color: d ? C.fg : C.red }}>{d ? label[d.status] : 'Falta'}{plateOk === true ? ' · placa ✔' : plateOk === false ? ' · placa por revisar ⚠️' : ''}</Text>
          </View>
        );
      })}
      <Mut>Elige qué documento vas a subir y toma la foto (mejor con buena luz y sin reflejos).</Mut>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 10 }}>
        {REQUIRED.map(k => <Chip key={k} t={DOC_TYPES[k].split(' (')[0]} on={sel === k} color={C.d} onPress={() => setSel(k)} />)}
      </ScrollView>
      {busy ? <ActivityIndicator color={C.d} /> : (
        <View style={s.row}><Btn t="📷 Tomar foto" color={C.d} small onPress={() => pick(true)} /><Btn t="🖼️ Elegir de galería" ghost small onPress={() => pick(false)} /></View>
      )}
      <Btn t={drv.submitted ? 'Solicitud enviada ✔' : 'Enviar para revisión'} color={drv.submitted ? C.mut : C.d} onPress={drv.submitted ? () => Alert.alert('CERQUITA', 'Tu solicitud ya está en revisión.') : submit} style={{ marginTop: 12 }} />
    </Card>
  );
}

// ===== Conductor =====
// Modo plataforma gratis (lo activa la administración desde el panel)
const freeOn = cfg => !!cfg?.free_mode && (!cfg.free_until || new Date(cfg.free_until) > new Date());
const FreeBox = ({ cfg }) => (
  <View style={{ backgroundColor: '#e8f7ee', borderColor: '#9fdcb6', borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 8 }}>
    <Text style={{ color: C.d, fontWeight: '800', fontSize: 15 }}>🎉 {cfg.free_message || '¡CERQUITA es gratis por tiempo limitado!'}</Text>
    <Text style={{ color: C.fg, marginTop: 4 }}>No te cobramos comisión y puedes conectarte sin recargar. Tu saldo no se toca.{cfg.free_until ? ` Válido hasta el ${new Date(cfg.free_until).toLocaleDateString('es-CO')}.` : ''}</Text>
  </View>
);

function DriverPromos({ drv, trips }) {
  const [p, setP] = useState(null);
  useEffect(() => {
    let alive = true;
    supabase.rpc('driver_promos').then(({ data }) => { if (alive && data) setP(data); });
    return () => { alive = false; };
  }, [drv.id, drv.balance, trips]);
  const L = p?.promos || [];
  if (!L.length) return null;
  const PN = { day: 'hoy', week: 'esta semana', month: 'este mes' };
  return (
    <Card>
      <Text style={s.h}>🎁 Mis promociones</Text>
      {L.map((x, i) => (
        <View key={i} style={{ borderTopWidth: i ? 1 : 0, borderColor: C.br, paddingVertical: 8 }}>
          <Text style={{ fontWeight: '700', color: C.fg }}>{x.description}</Text>
          {x.kind === 'trip_goal' && (
            <>
              <Mut>{x.done ? `✅ ¡Cumpliste la meta ${PN[x.goal_period]}! Te abonamos ${$c(x.bonus_amount)}.` : `Completa ${x.goal_trips} viajes ${PN[x.goal_period]} y gana ${$c(x.bonus_amount)}. Llevas ${Math.min(x.progress || 0, x.goal_trips)} de ${x.goal_trips}.`}</Mut>
              <View style={{ height: 8, backgroundColor: C.br, borderRadius: 4, marginTop: 6, overflow: 'hidden' }}>
                <View style={{ height: 8, width: `${Math.min(100, Math.round(((x.progress || 0) / x.goal_trips) * 100))}%`, backgroundColor: C.d }} />
              </View>
            </>
          )}
          {x.kind === 'commission' && <Mut>Mientras dure, pagas {x.commission_pct}% de comisión por viaje.</Mut>}
          {x.kind === 'welcome_bonus' && <Mut>✅ Recibiste tu bono de bienvenida de {$c(x.bonus_amount)}.</Mut>}
          {!!x.ends_at && <Mut>Hasta el {new Date(x.ends_at).toLocaleDateString('es-CO')}</Mut>}
        </View>
      ))}
    </Card>
  );
}

function Wallet({ drv, wallet = [], cfg, refresh }) {
  const [amt, setAmt] = useState(50000), [busy, setBusy] = useState(false), [open, setOpen] = useState(false);
  const free = freeOn(cfg);
  const low = !free && drv.balance < cfg.min_balance;
  const KIND = { recarga: 'Recarga', recarga_manual: 'Recarga', comision: 'Comisión de viaje', ajuste: 'Ajuste', bono: '🎁 Bono' };
  const sync = async () => {
    setBusy(true);
    try { await supabase.functions.invoke('wompi-sync'); } catch (e) {}
    setBusy(false);
    refresh();
  };
  const recharge = async () => {
    setBusy(true);
    const { data, error } = await supabase.functions.invoke('wompi-topup', { body: { amount: amt } });
    setBusy(false);
    if (error) {
      let msg = 'No se pudo abrir la recarga. Intenta de nuevo.';
      try { const j = await error.context.json(); if (j?.error) msg = j.error; } catch (e) {}
      return Alert.alert('CERQUITA', msg);
    }
    if (data?.url) Linking.openURL(data.url);
  };
  return (
    <Card>
      <View style={s.row}>
        <View><Mut>Saldo disponible</Mut><Text style={[s.kpi, low && { color: C.red }]}>{$c(drv.balance)}</Text></View>
        <Btn t={open ? 'Cerrar' : 'Recargar'} color={C.d} small onPress={() => setOpen(!open)} />
      </View>
      {free ? <FreeBox cfg={cfg} /> : <Mut>CERQUITA descuenta el {cfg.commission_pct}% de cada carrera de tu saldo.</Mut>}
      {low && <Text style={{ color: C.red, marginTop: 6 }}>Necesitas al menos {$c(cfg.min_balance)} para conectarte y recibir viajes. Recarga tu saldo.</Text>}
      {open && (
        <View style={{ marginTop: 10 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {[20000, 50000, 100000, 200000].map(v => <Chip key={v} t={$c(v)} on={amt === v} color={C.d} onPress={() => setAmt(v)} />)}
          </ScrollView>
          {busy ? <ActivityIndicator color={C.d} style={{ marginTop: 10 }} /> : <Btn t={`Pagar ${$c(amt)} con Wompi`} color={C.d} onPress={recharge} style={{ marginTop: 10 }} />}
          <Mut>Pagas con tarjeta, PSE o Nequi. El saldo se acredita al confirmar el pago.</Mut>
          <Btn t="🔄 Ya pagué: actualizar saldo" ghost small onPress={sync} style={{ marginTop: 8 }} />
        </View>
      )}
      {wallet.length > 0 && (
        <View style={{ marginTop: 10 }}>
          <Mut>Últimos movimientos</Mut>
          {wallet.map((w, i) => (
            <View key={i} style={[s.row, { paddingVertical: 3 }]}>
              <Text style={{ flex: 1, color: C.fg }}>{KIND[w.kind] || w.kind}</Text>
              <Text style={{ fontWeight: '700', color: w.amount < 0 ? C.red : C.d }}>{w.amount < 0 ? '−' : '+'}{$c(Math.abs(w.amount))}</Text>
            </View>
          ))}
        </View>
      )}
    </Card>
  );
}

function PayInfo({ drv, refresh }) {
  const [v, setV] = useState(drv.pay_info || '');
  const save = async () => { if (await m(supabase.from('drivers').update({ pay_info: v.trim() || null }).eq('id', drv.id))) { Alert.alert('CERQUITA', 'Guardado.'); refresh(); } };
  return (
    <Card>
      <Text style={s.h}>Cuenta para recibir transferencias</Text>
      <Mut>Los pasajeros que paguen por transferencia verán esto al aceptar tu oferta. Ej: Nequi 300 123 4567 a nombre de Juan Pérez</Mut>
      <Input placeholder="Nequi, Daviplata o Bancolombia…" value={v} onChangeText={setV} maxLength={120} style={{ marginTop: 8 }} />
      <Btn t="Guardar" color={C.d} small onPress={save} />
    </Card>
  );
}

function PickupInfo({ r }) {
  const [url, setUrl] = useState(null);
  if (!r.pickup_note && !r.pickup_photo_path) return null;
  const show = async () => {
    const { data, error } = await supabase.storage.from('ride-photos').createSignedUrl(r.pickup_photo_path, 300);
    if (error) return Alert.alert('CERQUITA', 'No se pudo cargar la foto.');
    setUrl(data.signedUrl);
  };
  return (
    <View style={{ marginTop: 6 }}>
      {r.pickup_note ? <Text style={{ color: C.fg }}>📌 Referencia: {r.pickup_note}</Text> : null}
      {r.pickup_photo_path && !url ? <Btn t="📷 Ver foto de la entrada" ghost small onPress={show} style={{ marginTop: 6 }} /> : null}
      {url ? <Image source={{ uri: url }} style={{ height: 200, borderRadius: 10, marginTop: 6 }} resizeMode="cover" /> : null}
    </View>
  );
}

function Req({ r, mine, pos, onOffer, onHide }) {
  const [v, setV] = useState('');
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const active = !!mine && mine.status === 'pending' && new Date(mine.expires_at).getTime() > now;
  const left = active ? Math.ceil((new Date(mine.expires_at).getTime() - now) / 1000) : 0;
  const won = mine?.status === 'accepted';
  const note = !mine || active || won ? null : mine.status === 'rejected' ? `El pasajero rechazó tu oferta de ${$c(mine.price)}. Puedes ofertar de nuevo.` : `Tu oferta de ${$c(mine.price)} venció. Puedes ofertar de nuevo.`;
  return (
    <Card>
      <View style={s.row}><Text style={{ fontWeight: '700', flex: 1 }}>{r.origin_name} → {r.dest_name}</Text><Text style={{ fontWeight: '800' }}>{$c(r.offered_fare)}</Text></View>
      <Mut>{r.distance_km} km · ~{r.est_minutes} min · Recomendada {$c(r.reference_fare)}</Mut>
      {pos && <Mut>📍 El pasajero está a {(hav(pos, { lat: r.origin_lat, lng: r.origin_lng }) * 1.3).toFixed(1)} km de ti · llegas en ~{Math.max(1, Math.ceil(hav(pos, { lat: r.origin_lat, lng: r.origin_lng }) * 1.3 / 24 * 60))} min</Mut>}
      <PickupInfo r={r} />
      {won ? <Mut>¡Te eligieron!</Mut> : active ? <Mut>Oferta enviada por {$c(mine.price)}. Esperando al pasajero… ({left}s)</Mut> : (
        <View style={{ marginTop: 8 }}>
          {note && <Text style={{ color: C.red, marginBottom: 6 }}>{note}</Text>}
          <Btn t={`Aceptar ${$c(r.offered_fare)}`} color={C.d} small onPress={() => onOffer(r.id, r.offered_fare)} />
          <View style={[s.row, { marginTop: 8 }]}>
            <Input style={{ flex: 1, marginBottom: 0 }} placeholder="Contraoferta" keyboardType="numeric" value={v} onChangeText={setV} />
            <Btn t="Contraofertar" ghost small onPress={() => onOffer(r.id, +v)} />
            <Btn t="Ocultar" ghost small onPress={() => onHide(r.id)} />
          </View>
        </View>
      )}
    </Card>
  );
}

// ===== Foto de perfil del conductor (la ve el pasajero en la oferta y en el viaje) =====
function DriverPhoto({ drv, docs = [], refresh }) {
  const [busy, setBusy] = useState(false), [ver, setVer] = useState(0);
  const f = [...docs].reverse().find(d => d.doc_type === 'foto' && d.status !== 'rejected');
  const rejected = !f && docs.some(d => d.doc_type === 'foto' && d.status === 'rejected');
  const take = async camera => {
    try {
      const perm = camera ? await ImagePicker.requestCameraPermissionsAsync() : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) return Alert.alert('CERQUITA', 'Necesito permiso para usar la cámara o tus fotos.');
      const opt = { base64: true, quality: 0.6, allowsEditing: true, aspect: [1, 1] };
      const res = camera ? await ImagePicker.launchCameraAsync({ ...opt, cameraType: ImagePicker.CameraType.front }) : await ImagePicker.launchImageLibraryAsync({ ...opt, mediaTypes: ['images'] });
      if (res.canceled || !res.assets?.[0]?.base64) return;
      setBusy(true);
      const path = `${drv.user_id}/foto-${Date.now()}.jpg`;
      const up = await supabase.storage.from('driver-docs').upload(path, b64ToBuffer(res.assets[0].base64), { contentType: 'image/jpeg' });
      if (up.error) throw up.error;
      if (await m(supabase.from('driver_documents').insert({ driver_id: drv.id, doc_type: 'foto', storage_path: path }))) { Alert.alert('CERQUITA', 'Foto guardada. Los pasajeros la verán en tus ofertas.'); setVer(v => v + 1); }
      refresh();
    } catch (e) { Alert.alert('CERQUITA', e.message || 'No se pudo subir la foto.'); }
    setBusy(false);
  };
  return (
    <View style={[s.card, !f && { borderColor: '#f3b8bf', backgroundColor: '#fff7f8' }]}>
      <View style={s.row}>
        <Avatar key={ver + (f?.created_at || '')} driverId={f ? drv.id : null} name={drv.display_name} size={64} />
        <View style={{ flex: 1, marginLeft: 10 }}>
          <Text style={{ fontWeight: '800', fontSize: 16, color: f ? C.fg : C.red }}>{f ? 'Tu foto de perfil' : '📷 Sube tu foto para conectarte'}</Text>
          <Mut>{f ? 'Los pasajeros ven tu foto, tu vehículo, el color y la placa antes de aceptar tu oferta.' : rejected ? 'Tu foto anterior fue rechazada. Toma una nueva: de frente, con buena luz y sin gafas oscuras ni gorra.' : 'Es obligatoria: los pasajeros la ven antes de aceptar tu oferta. De frente, con buena luz y sin gafas oscuras ni gorra.'}</Mut>
        </View>
      </View>
      {busy ? <ActivityIndicator color={C.d} style={{ marginTop: 10 }} /> : (
        <View style={[s.row, { marginTop: 10 }]}>
          <Btn t={f ? '🤳 Cambiar foto' : '🤳 Tomar selfie'} color={C.d} small onPress={() => take(true)} style={{ flex: 1 }} />
          <Btn t="🖼️ Galería" ghost small onPress={() => take(false)} />
        </View>
      )}
    </View>
  );
}

// ===== Zonas bloqueadas del conductor =====
const ZSIZES = [[500, '500 m'], [1000, '1 km'], [2000, '2 km'], [3000, '3 km']];
function ZoneEditor({ open, onClose, start, onSave }) {
  const [ctr, setCtr] = useState(null), [nm, setNm] = useState(''), [rad, setRad] = useState(1000), [bp, setBp] = useState(true), [bd, setBd] = useState(false);
  const mr = useRef(null);
  useEffect(() => { if (open && start) { setCtr({ lat: start.lat, lng: start.lng }); setNm(''); setRad(1000); setBp(true); setBd(false); } }, [open]);
  useEffect(() => { if (open && ctr) mr.current?.animateToRegion({ latitude: ctr.lat, longitude: ctr.lng, latitudeDelta: rad / 25000, longitudeDelta: rad / 25000 }, 300); }, [rad]);
  if (!open || !start) return null;
  const Check = ({ on, t, sub, onPress }) => <T onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8 }}><View style={{ width: 24, height: 24, borderRadius: 6, borderWidth: 2, borderColor: on ? C.d : C.br, backgroundColor: on ? C.d : C.card, alignItems: 'center', justifyContent: 'center', marginRight: 10 }}>{on && <Text style={{ color: '#fff', fontWeight: '800' }}>✓</Text>}</View><View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>{t}</Text><Mut>{sub}</Mut></View></T>;
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        <View style={{ flex: 1 }}>
          <MapView ref={mr} provider={PROVIDER_GOOGLE} style={{ flex: 1 }} showsUserLocation initialRegion={{ latitude: start.lat, longitude: start.lng, latitudeDelta: .05, longitudeDelta: .05 }} onRegionChangeComplete={g => setCtr({ lat: g.latitude, lng: g.longitude })}>
            {ctr && <Circle center={pt(ctr)} radius={rad} strokeColor="rgba(217,45,58,0.9)" fillColor="rgba(217,45,58,0.2)" strokeWidth={2} />}
          </MapView>
          <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontSize: 22, color: C.red }}>✛</Text></View>
          <T onPress={onClose} style={s.backBtn}><Text style={{ fontSize: 22 }}>←</Text></T>
          <View style={s.addrTop}><Text style={{ fontWeight: '700' }}>Mueve el mapa hasta el centro de la zona</Text></View>
        </View>
        <View style={s.sheet}>
          <Input placeholder="Nombre de la zona (ej: Barrio X)" value={nm} onChangeText={setNm} maxLength={40} />
          <Mut>Tamaño</Mut>
          <View style={{ flexDirection: 'row', marginVertical: 6 }}>{ZSIZES.map(([v, l]) => <Chip key={v} t={l} on={rad === v} color={C.red} onPress={() => setRad(v)} />)}</View>
          <Check on={bp} t="No recoger aquí" sub="No te llegan solicitudes que empiecen en esta zona" onPress={() => setBp(!bp)} />
          <Check on={bd} t="No llevar hasta aquí" sub="No te llegan solicitudes que terminen en esta zona" onPress={() => setBd(!bd)} />
          <Btn t="Guardar zona" color={C.d} style={{ marginTop: 8 }} onPress={() => {
            if (!nm.trim()) return Alert.alert('CERQUITA', 'Ponle un nombre a la zona.');
            if (!bp && !bd) return Alert.alert('CERQUITA', 'Elige al menos una opción: no recoger o no llevar.');
            onSave({ name: nm.trim(), lat: ctr.lat, lng: ctr.lng, radius_m: rad, block_pickup: bp, block_dropoff: bd });
          }} />
        </View>
      </View>
    </Modal>
  );
}
function Zones({ drv, pos, open, onClose }) {
  const [list, setList] = useState([]), [edit, setEdit] = useState(false), [start, setStart] = useState(null);
  const load = useCallback(async () => { const d = await q(supabase.from('driver_blocked_zones').select('*').eq('driver_id', drv.id).order('created_at')); if (d) setList(d); }, [drv.id]);
  useEffect(() => { if (open) load(); }, [open, load]);
  const add = async () => {
    let p = pos;
    if (!p) { try { const l = (await Location.getLastKnownPositionAsync()) || (await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced })); p = { lat: l.coords.latitude, lng: l.coords.longitude }; } catch (e) {} }
    if (!p) return Alert.alert('CERQUITA', 'Activa el GPS para elegir la zona en el mapa.');
    setStart(p); setEdit(true);
  };
  const save = async z => { if (await m(supabase.from('driver_blocked_zones').insert({ ...z, driver_id: drv.id }))) { setEdit(false); load(); } };
  const toggle = async z => { if (await m(supabase.from('driver_blocked_zones').update({ active: !z.active }).eq('id', z.id))) load(); };
  const del = z => Alert.alert('Borrar zona', `¿Borrar «${z.name}»?`, [{ text: 'No', style: 'cancel' }, { text: 'Borrar', style: 'destructive', onPress: async () => { if (await m(supabase.from('driver_blocked_zones').delete().eq('id', z.id))) load(); } }]);
  const lbl = z => [z.block_pickup && 'No recoger', z.block_dropoff && 'No llevar'].filter(Boolean).join(' · ');
  return (
    <>
      <Sheet open={open && !edit} onClose={onClose} title="Zonas bloqueadas">
        <Mut>No recibirás solicitudes que empiecen o terminen en estas zonas. Puedes pausarlas cuando quieras.</Mut>
        {list.length > 0 && <MapView provider={PROVIDER_GOOGLE} style={{ height: 180, borderRadius: 12, marginVertical: 10 }} initialRegion={{ latitude: list[0].lat, longitude: list[0].lng, latitudeDelta: .12, longitudeDelta: .12 }}>
          {list.map(z => <Circle key={z.id} center={pt(z)} radius={z.radius_m} strokeColor={z.active ? 'rgba(217,45,58,0.9)' : 'rgba(120,120,120,0.7)'} fillColor={z.active ? 'rgba(217,45,58,0.2)' : 'rgba(120,120,120,0.15)'} strokeWidth={2} />)}
        </MapView>}
        {list.length === 0 && <Text style={{ color: C.mut, marginVertical: 12 }}>Aún no tienes zonas bloqueadas.</Text>}
        {list.map(z => (
          <View key={z.id} style={s.offer}>
            <View style={{ flex: 1 }}><Text style={{ fontWeight: '700' }}>{z.name}</Text><Mut>{z.radius_m >= 1000 ? z.radius_m / 1000 + ' km' : z.radius_m + ' m'} · {lbl(z)}</Mut></View>
            <Chip t={z.active ? 'Activa' : 'Pausada'} on={z.active} color={C.d} onPress={() => toggle(z)} />
            <T onPress={() => del(z)} style={{ padding: 6 }}><Text style={{ fontSize: 18 }}>🗑️</Text></T>
          </View>
        ))}
        <Btn t="+ Agregar zona" color={C.d} onPress={add} style={{ marginTop: 12 }} />
      </Sheet>
      <ZoneEditor open={edit} start={start} onClose={() => setEdit(false)} onSave={save} />
    </>
  );
}

function Driver({ uid, cfg, cats, D, refresh }) {
  const [zonesOpen, setZonesOpen] = useState(false);
  const ds = D.susp || {};
  const dSusp = ds.driver_until && (isForever(ds.driver_until) || new Date(ds.driver_until) > new Date());
  const SuspCard = () => <View style={{ backgroundColor: '#fdecee', borderColor: '#f3b8bf', borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 10 }}>
    <Text style={{ color: C.red, fontWeight: '800', fontSize: 16 }}>⛔ Cuenta de conductor suspendida</Text>
    <Text style={{ color: C.fg, marginTop: 4 }}>No puedes conectarte ni enviar ofertas {untilTxt(ds.driver_until)}.</Text>
    {!!leftTxt(ds.driver_until) && <Text style={{ fontWeight: '700', marginTop: 4 }}>{leftTxt(ds.driver_until)}</Text>}
    {!!ds.driver_reason && <Text style={{ color: C.fg, marginTop: 4 }}>Motivo: {ds.driver_reason}</Text>}
    <Btn t="💬 Escribir a soporte por WhatsApp" color={C.d} small onPress={() => supportWA('Hola, mi cuenta de conductor en CERQUITA aparece suspendida y quiero revisar mi caso.')} style={{ marginTop: 10 }} />
  </View>;
  const drv = D.drv;
  const [f, setF] = useState({ name: '', cat: 'carro', model: '', plate: '', color: '' }), [hid, setHid] = useState([]), [pos, setPos] = useState(null);
  useEffect(() => {
    if (!drv?.online) return;
    let sub, alive = true;
    (async () => {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted' || !alive) return;
      const save = c => { setPos({ lat: c.latitude, lng: c.longitude }); return m(supabase.from('driver_locations').upsert({ driver_id: drv.id, lat: c.latitude, lng: c.longitude, heading: c.heading, updated_at: new Date().toISOString() })); };
      try { await save((await Location.getCurrentPositionAsync({})).coords); } catch (e) { Alert.alert('CERQUITA', 'Activa el GPS para recibir solicitudes cercanas.'); }
      if (!alive) return;
      sub = await Location.watchPositionAsync({ accuracy: Location.Accuracy.High, distanceInterval: 0, timeInterval: D.cur ? 3000 : 10000 }, l => save(l.coords));
    })();
    return () => { alive = false; sub?.remove(); };
  }, [drv?.online, drv?.id, !!D.cur]);

  // Segundo plano: la ubicación sigue enviándose con la app minimizada (con aviso fijo en la barra)
  useEffect(() => {
    if (!drv) return;
    (async () => {
      try {
        if (drv.online) {
          await AsyncStorage.setItem('cq_driver_id', drv.id);
          const fg = await Location.requestForegroundPermissionsAsync();
          if (fg.status !== 'granted') return;
          if (!(await AsyncStorage.getItem('cq_bg_ok'))) {
            const okDisc = await new Promise(res => Alert.alert('Ubicación en segundo plano', 'Cerquita Móvil recopila tu ubicación para que recibas solicitudes de viaje cercanas y para mostrarle tu posición al pasajero durante el viaje, incluso cuando la app está cerrada o no la estás usando, mientras estés conectado como conductor. Puedes desconectarte cuando quieras.', [
              { text: 'Ahora no', style: 'cancel', onPress: () => res(false) },
              { text: 'Entendido', onPress: () => res(true) },
            ], { cancelable: false }));
            if (!okDisc) return;
            await AsyncStorage.setItem('cq_bg_ok', '1');
          }
          const bg = await Location.requestBackgroundPermissionsAsync();
          if (bg.status !== 'granted') return Alert.alert('CERQUITA', 'Para recibir solicitudes con la app minimizada, entra a Ajustes → Aplicaciones → CERQUITA → Ubicación y elige "Permitir todo el tiempo".');
          if (!(await Location.hasStartedLocationUpdatesAsync(BG_TASK))) {
            await Location.startLocationUpdatesAsync(BG_TASK, { accuracy: Location.Accuracy.Balanced, timeInterval: 8000, distanceInterval: 0, pausesUpdatesAutomatically: false, foregroundService: { notificationTitle: 'CERQUITA en línea', notificationBody: 'Recibiendo solicitudes de viaje cercanas', notificationColor: '#1769ff' } });
          }
        } else {
          await AsyncStorage.removeItem('cq_driver_id');
          if (await Location.hasStartedLocationUpdatesAsync(BG_TASK)) await Location.stopLocationUpdatesAsync(BG_TASK);
        }
      } catch (e) { console.log('bg:', e?.message); }
    })();
  }, [drv?.online, drv?.id]);

  // Aviso con vibración cuando llega una solicitud nueva cercana (el sonido en segundo plano lo da la notificación push)
  const seen = useRef(null);
  const idsKey = (D.req || []).filter(x => !hid.includes(x.id)).map(x => x.id).join(',');
  useEffect(() => {
    if (!drv?.online) { seen.current = null; return; }
    (async () => {
      try {
        await Notifications.requestPermissionsAsync();
        if (Platform.OS === 'android') await Notifications.setNotificationChannelAsync('solicitudes', { name: 'Solicitudes de viaje', importance: Notifications.AndroidImportance.MAX, vibrationPattern: [0, 500, 300, 500], sound: 'default' });
      } catch (e) {}
    })();
  }, [drv?.online]);
  useEffect(() => {
    if (!drv?.online) return;
    const cur = (D.req || []).filter(x => !hid.includes(x.id));
    if (seen.current === null) seen.current = new Set();
    const fresh = cur.filter(x => !seen.current.has(x.id));
    cur.forEach(x => seen.current.add(x.id));
    if (!fresh.length) return;
    Vibration.vibrate([0, 600, 300, 600, 300, 600]);
  }, [idsKey, drv?.online]);

  // Le avisa al pasajero que este conductor está viendo su solicitud
  const marked = useRef(new Set());
  useEffect(() => {
    (D.req || []).forEach(x => { if (!marked.current.has(x.id)) { marked.current.add(x.id); supabase.rpc('mark_ride_seen', { p_ride: x.id }); } });
  }, [idsKey]);

  const register = async () => {
    if (!f.name.trim() || !f.model.trim() || !f.plate.trim()) return Alert.alert('CERQUITA', 'Completa nombre, vehículo y placa.');
    const d = await q(supabase.from('drivers').insert({ user_id: uid, display_name: f.name.trim(), category: f.cat }).select().single());
    if (!d) return Alert.alert('CERQUITA', 'No se pudo registrar. Intenta de nuevo.');
    if (await m(supabase.from('vehicles').insert({ driver_id: d.id, model: f.model.trim(), plate: f.plate.trim().toUpperCase(), color: f.color || null }))) Alert.alert('CERQUITA', 'Registro creado. Ahora sube tu foto y los documentos para enviar tu solicitud.');
    refresh();
  };
  const online = async () => { if (await m(supabase.from('drivers').update({ online: !drv.online }).eq('id', drv.id))) refresh(); };
  const offer = async (rid, p) => { if (await m(supabase.from('offers').insert({ ride_id: rid, driver_id: drv.id, price: Math.round(p / 100) * 100, eta_minutes: 5 }))) refresh(); };
  const next = async id => { const { error } = await supabase.rpc('advance_ride', { p_ride: id }); if (error) Alert.alert('CERQUITA', error.message); refresh(); };

  if (!drv) return (
    <ScrollView contentContainerStyle={{ padding: 12 }} keyboardShouldPersistTaps="handled">
      <Card>
        <Text style={s.h}>Registrarme como conductor</Text>
        <Input placeholder="Nombre completo" value={f.name} onChangeText={v => setF({ ...f, name: v })} />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 10 }}>{Object.values(cats).map(x => <Chip key={x.code} t={x.name.replace('CERQUITA ', '')} on={f.cat === x.code} color={C.d} onPress={() => setF({ ...f, cat: x.code })} />)}</ScrollView>
        <Input placeholder="Vehículo (marca y modelo)" value={f.model} onChangeText={v => setF({ ...f, model: v })} />
        <Input placeholder="Placa" autoCapitalize="characters" value={f.plate} onChangeText={v => setF({ ...f, plate: v })} />
        <Input placeholder="Color" value={f.color} onChangeText={v => setF({ ...f, color: v })} />
        <Btn t="Enviar registro" color={C.d} onPress={register} />
        <Mut>Siguiente paso: subir tu foto y los documentos del vehículo (SOAT, tecnomecánica y tarjeta de propiedad). Son obligatorios y la placa debe coincidir en todos.</Mut>
      </Card>
    </ScrollView>
  );
  if (drv.status !== 'approved') return <ScrollView contentContainerStyle={{ padding: 12 }} keyboardShouldPersistTaps="handled">{dSusp && <SuspCard />}<Card><Text style={s.h}>{drv.display_name}</Text><Text>{drv.status === 'pending' ? (drv.submitted ? 'Tu solicitud está en revisión. Te avisaremos cuando te aprueben.' : 'Para enviar tu solicitud sube tu foto y todos los documentos del vehículo. Son obligatorios.') : `Estado de tu cuenta: ${{ rejected: 'rechazada', suspended: 'suspendida' }[drv.status]}. Escríbenos si crees que es un error.`}</Text></Card>{drv.status === 'pending' && <Docs drv={drv} docs={D.docs} refresh={refresh} />}</ScrollView>;

  const gross = (D.dh || []).reduce((a, x) => a + x.amount, 0), net = gross - (D.dh || []).reduce((a, x) => a + x.commission_amount, 0), v = drv.vehicles?.[0], cur = D.cur;
  if (cur) return <DriverTrip cur={cur} pos={pos} next={next} uid={uid} payInfo={drv.pay_info} />;
  const list = (D.req || []).filter(x => !hid.includes(x.id));
  return (
    <View style={{ flex: 1 }}>
      {cur && (
        <MapView style={{ height: 240 }} showsUserLocation initialRegion={{ latitude: cur.origin_lat, longitude: cur.origin_lng, latitudeDelta: .05, longitudeDelta: .05 }}>
          <Marker coordinate={{ latitude: cur.origin_lat, longitude: cur.origin_lng }} pinColor="green" title="Recoger" />
          <Marker coordinate={{ latitude: cur.dest_lat, longitude: cur.dest_lng }} pinColor="red" title="Destino" />
          <Polyline coordinates={[{ latitude: cur.origin_lat, longitude: cur.origin_lng }, { latitude: cur.dest_lat, longitude: cur.dest_lng }]} strokeColor={C.d} strokeWidth={3} />
        </MapView>
      )}
      <ScrollView contentContainerStyle={{ padding: 12 }} keyboardShouldPersistTaps="handled">
        {dSusp && <SuspCard />}
        <View style={s.row}>
          <Card><Mut>Ganancias netas</Mut><Text style={s.kpi}>{$c(net)}</Text></Card>
          <Card><Mut>Servicios</Mut><Text style={s.kpi}>{(D.dh || []).length}</Text></Card>
          <Card><Mut>Calificación</Mut><Text style={s.kpi}>★ {drv.rating_avg}</Text></Card>
        </View>
        <DriverPhoto drv={drv} docs={D.docs} refresh={refresh} />
        <Wallet drv={drv} wallet={D.wallet} cfg={cfg} refresh={refresh} />
        <DriverPromos drv={drv} trips={(D.dh || []).length} />
        <PayInfo drv={drv} refresh={refresh} />
        <Card>
          <Text style={{ fontWeight: '700' }}>{v?.model} · {v?.plate} · {cats[drv.category]?.name}</Text>
          <Mut>{freeOn(cfg) ? '🎉 Comisión 0% · plataforma gratis' : D.plan ? `Plan ${D.plan.plans?.name} · comisión ${D.plan.plans?.commission_pct}% · vence ${new Date(D.plan.ends_at).toLocaleDateString('es-CO')}` : `Comisión general ${cfg.commission_pct}%`}</Mut>
          <Btn t={drv.online ? 'Desconectarme' : 'Conectarme'} color={drv.online ? C.red : C.d} onPress={() => (dSusp && !drv.online ? Alert.alert('Cuenta suspendida', `No puedes conectarte ${untilTxt(ds.driver_until)}.`) : !drv.online && !(D.docs || []).some(d => d.doc_type === 'foto' && d.status !== 'rejected') ? Alert.alert('Falta tu foto', 'Sube tu foto de perfil (arriba, «Tomar selfie») para poder conectarte. Los pasajeros la ven antes de aceptar tu oferta.') : online())} style={{ marginTop: 8 }} />
          <Btn t="🚫 Zonas bloqueadas" ghost small onPress={() => setZonesOpen(true)} style={{ marginTop: 8 }} />
        </Card>
        <Zones drv={drv} pos={pos} open={zonesOpen} onClose={() => setZonesOpen(false)} />
        {cur ? (
          <Card>
            <Text style={s.h}>{ST[cur.status]}</Text>
            <Text>{cur.passenger_name} · {cur.origin_name} → {cur.dest_name} · {cur.distance_km} km</Text>
            <Text style={{ color: C.d, fontWeight: '700' }}>💵 Cobra al pasajero {$c(cur.agreed_fare - ([].concat(cur.payments || [])[0]?.discount_amount || 0))} ({cur.payment_method})</Text>
            <PickupInfo r={cur} />
            <Mut>Tarifa acordada {$c(cur.agreed_fare)} (neto {$c(cur.agreed_fare - ([].concat(cur.payments || [])[0]?.commission_amount ?? 0))}) · {cur.payment_method}</Mut>
            {([].concat(cur.payments || [])[0]?.discount_amount || 0) > 0 && <Text style={{ color: C.d, marginTop: 6 }}>El pasajero usó un descuento y paga {$c(cur.agreed_fare - [].concat(cur.payments)[0].discount_amount)}. Tus ganancias no cambian: CERQUITA asume el descuento.</Text>}
            <Btn t={{ accepted: 'Confirmar llegada', arrived: 'Iniciar viaje', ongoing: 'Finalizar viaje' }[cur.status]} color={C.d} onPress={() => next(cur.id)} style={{ marginTop: 10 }} />
          </Card>
        ) : !drv.online ? <Mut>Conéctate para recibir solicitudes cercanas.</Mut> : (
          <>
            {list.length === 0 && <Mut>Sin solicitudes cercanas por ahora ({cfg.search_radius_km} km a la redonda). Solo recibes solicitudes de {cats[drv.category]?.name}. Se actualizan en tiempo real.</Mut>}
            {list.map(x => <Req key={x.id} r={x} pos={pos} mine={(D.mo || []).find(o => o.ride_id === x.id)} onOffer={offer} onHide={id => setHid([...hid, id])} />)}
          </>
        )}
        {cur && <Chat rideId={cur.id} uid={uid} who={cur.passenger_name || 'el pasajero'} />}
      </ScrollView>
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 50 },
  top: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', paddingHorizontal: 12, paddingBottom: 8 },
  logo: { fontWeight: '800', fontSize: 18, color: C.p, marginRight: 'auto' },
  card: { backgroundColor: C.card, borderColor: C.br, borderWidth: 1, borderRadius: 14, padding: 14, marginBottom: 10 },
  h: { fontSize: 16, fontWeight: '700', marginBottom: 6, color: C.fg },
  btn: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center' },
  chip: { borderWidth: 1, borderColor: C.br, backgroundColor: C.card, borderRadius: 20, paddingHorizontal: 12, paddingVertical: 8, marginRight: 6 },
  input: { borderWidth: 1, borderColor: C.br, backgroundColor: C.bg, borderRadius: 10, padding: 10, marginBottom: 10, color: C.fg },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  price: { fontSize: 28, fontWeight: '800', color: C.fg },
  kpi: { fontSize: 18, fontWeight: '800', color: C.fg },
  offer: { flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderTopWidth: 1, borderTopColor: C.br },
  aField: { flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: C.br, backgroundColor: '#f7f9fb', borderRadius: 14, paddingHorizontal: 12, marginBottom: 12 },
  aBig: { borderRadius: 16, paddingVertical: 16, alignItems: 'center', justifyContent: 'center' },
  aBigT: { color: '#fff', fontSize: 17, fontWeight: '800' },
  burger: { width: 42, height: 42, borderRadius: 21, backgroundColor: C.card, borderWidth: 1, borderColor: C.br, alignItems: 'center', justifyContent: 'center' },
  drawer: { width: '80%', maxWidth: 340, backgroundColor: C.card, paddingHorizontal: 18, paddingTop: Platform.OS === 'android' ? (StatusBar.currentHeight || 24) : 50 },
  mItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, borderBottomWidth: 1, borderBottomColor: '#eef1f4' },
  sheet: { backgroundColor: C.card, borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 16, paddingBottom: 24, maxHeight: '85%' },
  dim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: 24 },
  popup: { backgroundColor: C.card, borderRadius: 20, padding: 20, width: '100%', maxWidth: 380 },
  popIcon: { width: 64, height: 64, borderRadius: 32, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 10 },
  backBtn: { position: 'absolute', top: Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 8 : 54, left: 12, width: 44, height: 44, borderRadius: 22, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', elevation: 4 },
  addrTop: { position: 'absolute', top: Platform.OS === 'android' ? (StatusBar.currentHeight || 24) + 8 : 54, left: 66, right: 12, backgroundColor: C.card, borderRadius: 12, padding: 10, elevation: 4 },
  etaBox: { position: 'absolute', top: 10, left: 10, backgroundColor: C.p, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 8, elevation: 4 },
  shield: { position: 'absolute', right: 10, bottom: 10, width: 50, height: 50, borderRadius: 25, backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', elevation: 5 },
  plate: { borderWidth: 2, borderColor: C.fg, backgroundColor: '#ffd84d', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4 },
});
