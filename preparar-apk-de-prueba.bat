@echo off
chcp 65001 >nul
echo ============================================================
echo   CERQUITA MOVIL - Preparar APK de prueba con actualizacion automatica
echo ============================================================
echo.
echo Este archivo hace todo solo. Si te pide iniciar sesion en Expo, hazlo.
echo.
cd /d "%~dp0"
echo [1/4] Trayendo los ultimos cambios de GitHub...
git pull origin main
if errorlevel 1 goto error
echo.
echo [2/4] Instalando la actualizacion automatica (expo-updates)...
call npx expo install expo-updates
if errorlevel 1 goto error
echo.
echo [3/4] Guardando el cambio en GitHub...
git add package.json package-lock.json
git commit -m "Agrega expo-updates (actualizacion automatica)"
git push origin main
echo.
echo [4/4] Construyendo la APK de prueba en la nube (tarda unos 15 minutos)...
call npx eas-cli build --platform android --profile preview
if errorlevel 1 goto error
echo.
echo LISTO. Abre el enlace que aparece arriba desde tu celular para descargar la APK.
pause
exit /b 0
:error
echo.
echo ALGO FALLO. Toma una captura de esta ventana y mandamela.
pause
exit /b 1
