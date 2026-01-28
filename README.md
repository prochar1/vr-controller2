# VR Controller (Expo prototype)

Simple Expo/React Native prototype to discover devices on the local network, send UDP `START`/`STOP` commands to port `52000`, and play one local video `vr_show.mp4` while tracking per-device progress.

Quick start

1. Install dependencies:

```bash
npm install
```

2. Because the app uses native UDP (`react-native-udp`) and `react-native-video`, use EAS prebuild or a dev client:

```bash
# install EAS CLI if not installed
npm install -g eas-cli

# build dev client (or run prebuild then run via Android Studio)
eas build --profile development --platform android
```

3. Put your `vr_show.mp4` into the device's Documents folder or adjust the path in `App.js`.

Notes

- This is a prototype. For a managed Expo app you must use EAS prebuild / dev client to include `react-native-udp`.
- You can adjust UDP payloads and discovery behavior in `App.js`.
