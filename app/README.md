# 럼블범블 앱 (iOS / Android)

Capacitor 9로 웹 게임(저장소 루트 `index.html`, `media/`, `bgm/`, `sfx/`, `fonts/`, `vendor/`)을 그대로 앱에 넣습니다. 게임 코드를 따로 고칠 필요는 없고, 웹을 고치면 `npm run sync` 한 번으로 앱에 반영됩니다.

## 준비물
- Node 24 이상 (Capacitor 9 요구)
- Android: Android Studio (JDK 21 포함)
- iOS: Mac + Xcode 26 이상, Apple Developer 계정 (기기 설치·출시용)

## 명령
```
cd app
npm ci
npm run sync      # 웹 파일 복사 + iOS/Android 프로젝트에 반영
npm run android   # Android Studio 열기 → ▶ 실행
npm run ios       # Xcode 열기 → Signing에서 팀 고르고 ▶ 실행
```
테스트 APK는 GitHub Actions의 "Android test APK"가 푸시마다 만들어 둡니다 (Actions 탭 → 실행 → 맨 아래 rumble-bumble-apk).

## 앱 전용 처리 (index.html)
- `window.RB_APP`: 앱 안이면 true. 방 초대 링크는 앱 안에서도 공개 주소(github.io)로 만듭니다.
- 앱 안에서는 새 버전 자동 새로고침 검사를 하지 않습니다 (파일이 앱에 들어 있음).
- 멀티플레이·랭킹 서버(`server/`)는 앱 주소 `capacitor://localhost`(iOS), `https://localhost`(Android)를 허용해야 합니다.

## 출시 전에 정할 것
- 앱 ID `com.puertpoyo.rumblebumble` (스토어에 올린 뒤엔 못 바꿈)
- 아이콘: RB 도트 아이콘(RB 글자 + 쫑 얼굴) 적용됨 (12/15). 원본 128칸 도트를 8배로 키운 `assets/icon-only.png`(iOS 1024), 안드로이드 적응형은 `icon-foreground.png`(7배, 원형 안전 영역 안) + `icon-background.png`. 각 해상도 PNG는 이미 넣어 두었어요.
- 스플래시: `assets/`의 원본을 바꾸고 `npx @capacitor/assets generate --iconBackgroundColor '#121a33' --splashBackgroundColor '#121a33'`
- 버전: Android `android/app/build.gradle`의 versionCode/versionName, iOS Xcode의 Version/Build

## 출시 빌드 (12/15)
### Android (Google Play, AAB)
1. 업로드 키는 한 번만 만들고 Han 맥에만 둡니다 (잃어버리면 Play 고객센터로 재설정해야 함):
   `keytool -genkeypair -v -keystore ~/rb-keys/upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000`
2. `app/android/keystore.properties` (git에 안 올라감):
   ```
   storeFile=/Users/<me>/rb-keys/upload.jks
   storePassword=…
   keyAlias=upload
   keyPassword=…
   ```
3. 올릴 때마다 `android/app/build.gradle`의 `versionCode`를 1씩 올리고 `versionName`을 맞춘 뒤 `npm install && npm run aab`
   → `android/app/build/outputs/bundle/release/app-release.aab`를 Play Console 비공개 테스트 트랙에 올립니다.
4. Play 앱 서명(Google이 배포 키 보관)을 켭니다. 우리는 업로드 키만 가집니다.

### iOS (App Store, 준비만)
- Xcode → Product → Archive → Distribute → App Store Connect 업로드. Version/Build를 올리고, 팀은 JONGHAN PARK.
- 개인정보처리방침: https://puertpoyo-cell.github.io/rumble-bumble/privacy.html
