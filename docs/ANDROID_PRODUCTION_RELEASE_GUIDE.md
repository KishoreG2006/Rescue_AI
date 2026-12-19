# RescueNet AI — Android Production Release Guide

## 1. Security Configuration Implemented
Both `flutter/rescuenetai` and `flutter/ambulance_driver` have been updated with:
- `android:allowBackup="false"` in `AndroidManifest.xml` (prevents Android Auto Backup from copying local SQLite/session data).
- `usesCleartextTraffic` parameterized via `manifestPlaceholders`: `true` in `debug`, `false` in `release` (`build.gradle.kts`).
- Conditional `signingConfigs.create("release")` in `build.gradle.kts` reading from untracked `android/key.properties` (see `android/key.properties.example`) or environment variables (`RESCUENET_KEYSTORE_PATH`, `RESCUENET_KEYSTORE_PASSWORD`, `RESCUENET_KEY_ALIAS`, `RESCUENET_KEY_PASSWORD`).

## 2. Generating a Production Keystore (Local / CI Only — Never Commit)
```powershell
keytool -genkeypair -v -keystore rescuenet-release.jks -keyalg RSA -keysize 2048 -validity 10000 -alias rescuenet
```
Create `android/key.properties` locally (already gitignored or untracked) and never commit `*.jks` or `key.properties`.

## 3. Building Signed Release APKs
```powershell
flutter build apk --release --dart-define=API_BASE_URL=https://api.rescuenet.example.com
```
*(Note: No production keystore has been provisioned in this workspace; actual release signing and Samsung Android 15 physical-device verification remain pending.)*
