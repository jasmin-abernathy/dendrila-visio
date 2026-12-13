#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
test -n "$SDK"
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-35/android.jar"
test -f "$JAR"
rm -rf out
mkdir -p out/classes out/dex out/test
SRC=src/main/java/org/lepotager/dendrila/visio
javac --release 8 -d out/test "$SRC/VaultCrypto.java" "$SRC/InstanceUrl.java" tests/Smoke.java
java -cp out/test org.lepotager.dendrila.visio.Smoke
"$BT/aapt2" compile --dir src/main/res -o out/res.zip
"$BT/aapt2" link -I "$JAR" --manifest src/main/AndroidManifest.xml -o out/unsigned.apk out/res.zip
javac --release 8 -encoding UTF-8 -classpath "$JAR" -d out/classes "$SRC/"*.java
"$BT/d8" --min-api 26 --lib "$JAR" --output out/dex $(find out/classes -name '*.class')
zip -q -j -0 out/unsigned.apk out/dex/classes.dex
"$BT/zipalign" -f 4 out/unsigned.apk out/aligned.apk
# Test signing only. For production supply a persistent signing keystore through the environment.
if [[ -z "${DENDRILA_KEYSTORE:-}" ]]; then
  keytool -genkeypair -keystore out/test-signing.jks -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Dendrila Visio Test" -noprompt
  export DENDRILA_KEYSTORE="$PWD/out/test-signing.jks" DENDRILA_KEY_ALIAS=androiddebugkey DENDRILA_KEY_PASSWORD=android DENDRILA_STORE_PASSWORD=android
fi
"$BT/apksigner" sign --ks "$DENDRILA_KEYSTORE" --ks-key-alias "$DENDRILA_KEY_ALIAS" --ks-pass env:DENDRILA_STORE_PASSWORD --key-pass env:DENDRILA_KEY_PASSWORD --out out/Dendrila-Visio-0.1.0-test.apk out/aligned.apk
"$BT/apksigner" verify --verbose --print-certs out/Dendrila-Visio-0.1.0-test.apk
"$BT/aapt2" dump badging out/Dendrila-Visio-0.1.0-test.apk
sha256sum out/Dendrila-Visio-0.1.0-test.apk
