@echo off
rem ============================================================
rem Stand mobile shell - one-click Android debug build (Stage 2M)
rem
rem Prereqs:
rem   * Node 20+ with npm                (this machine: v22.20.0 OK)
rem   * JDK 21 (Temurin)                 (this machine: Adoptium 21.0.13.1 OK)
rem   * Android SDK with:
rem       platform-tools
rem       platforms;android-35
rem       build-tools;35.0.0
rem     ANDROID_HOME / ANDROID_SDK_ROOT env var, or %LOCALAPPDATA%\Android\Sdk
rem
rem Output: android\app\build\outputs\apk\debug\app-debug.apk
rem ============================================================
setlocal EnableExtensions
cd /d "%~dp0.."
echo [1/5] mobile shell root: %CD%

rem ---- 1) Pin JDK 21 (machine JAVA_HOME may point to another JDK) ----
set "JDK21="
if defined STAND_MOBILE_JDK if exist "%STAND_MOBILE_JDK%\bin\java.exe" set "JDK21=%STAND_MOBILE_JDK%"
if not defined JDK21 for %%D in (
  "C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot"
  "%JAVA_HOME%"
) do (
  if not defined JDK21 if exist "%%~D\bin\java.exe" set "JDK21=%%~D"
)
if not defined JDK21 (
  echo [ERROR] JDK 21 not found. Set STAND_MOBILE_JDK or install Temurin 21.
  exit /b 2
)
set "JAVA_HOME=%JDK21%"
set "PATH=%JAVA_HOME%\bin;%PATH%"
echo [2/5] JAVA_HOME pinned to: %JAVA_HOME%
java -version 2>&1 | findstr /i version

rem ---- 2) Locate Android SDK ----
set "SDK="
if defined ANDROID_HOME if exist "%ANDROID_HOME%\platform-tools" set "SDK=%ANDROID_HOME%"
if not defined SDK if defined ANDROID_SDK_ROOT if exist "%ANDROID_SDK_ROOT%\platform-tools" set "SDK=%ANDROID_SDK_ROOT%"
if not defined SDK if exist "%LOCALAPPDATA%\Android\Sdk\platform-tools" set "SDK=%LOCALAPPDATA%\Android\Sdk"
if not defined SDK if defined STAND_MOBILE_SDK if exist "%STAND_MOBILE_SDK%\platform-tools" set "SDK=%STAND_MOBILE_SDK%"
if not defined SDK (
  echo [ERROR] Android SDK not found.
  echo   Checked: ANDROID_HOME, ANDROID_SDK_ROOT, %%LOCALAPPDATA%%\Android\Sdk, STAND_MOBILE_SDK
  echo   Fix: install Android SDK command-line tools, then run:
  echo     sdkmanager "platform-tools" "platforms;android-35" "build-tools;35.0.0"
  echo   See mobile/README.md "missing-toolchain".
  exit /b 2
)
echo [3/5] ANDROID SDK: %SDK%

rem ---- 3) Write android/local.properties (sdk.dir, escaped backslashes) ----
> android\local.properties echo sdk.dir=%SDK:\=\\%

rem ---- 4) Sync web assets + plugin into the android project ----
echo [4/5] npx cap sync android
call npx cap sync android || exit /b 3

rem ---- 5) Gradle debug build (first run downloads Gradle 8.11.1 + AGP deps) ----
echo [5/5] gradlew assembleDebug
pushd android
call gradlew.bat assembleDebug --no-daemon || (popd & exit /b 4)
popd
echo.
echo [OK] APK: android\app\build\outputs\apk\debug\app-debug.apk
echo Install on a device: adb install -r android\app\build\outputs\apk\debug\app-debug.apk
endlocal
