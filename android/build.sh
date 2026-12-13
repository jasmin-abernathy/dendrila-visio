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
VERSION_NAME="${DENDRILA_VERSION_NAME:-0.2.0}"
VERSION_CODE="${DENDRILA_VERSION_CODE:-3}"
[[ "$VERSION_NAME" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-build\.[1-9][0-9]*)?$ ]]
[[ "$VERSION_CODE" =~ ^[1-9][0-9]*$ ]]
APK=out/dendrila-visio.apk
python3 - "$VERSION_NAME" "$VERSION_CODE" <<'PYVERSION'
import sys,xml.etree.ElementTree as E
ns="http://schemas.android.com/apk/res/android"
E.register_namespace("android",ns)
tree=E.parse("src/main/AndroidManifest.xml")
tree.getroot().set("{"+ns+"}versionName",sys.argv[1])
tree.getroot().set("{"+ns+"}versionCode",sys.argv[2])
tree.write("out/AndroidManifest.xml",encoding="utf-8",xml_declaration=True)
PYVERSION
SRC=src/main/java/org/lepotager/dendrila/visio
javac --release 8 -d out/test "$SRC/VaultCrypto.java" "$SRC/InstanceUrl.java" tests/Smoke.java
java -cp out/test org.lepotager.dendrila.visio.Smoke
"$BT/aapt2" compile --dir src/main/res -o out/res.zip
"$BT/aapt2" link -I "$JAR" --manifest out/AndroidManifest.xml -o out/unsigned.apk out/res.zip
javac --release 8 -encoding UTF-8 -classpath "$JAR" -d out/classes "$SRC/"*.java
"$BT/d8" --min-api 26 --lib "$JAR" --output out/dex $(find out/classes -name '*.class')
zip -q -j -0 out/unsigned.apk out/dex/classes.dex
"$BT/zipalign" -f 4 out/unsigned.apk out/aligned.apk
# Test signing only. For production supply a persistent signing keystore through the environment.
if [[ -z "${DENDRILA_KEYSTORE:-}" ]]; then
  [[ "${DENDRILA_REQUIRE_RELEASE_KEY:-0}" != 1 ]] || { echo "Permanent signing key missing"; exit 1; }
  keytool -genkeypair -keystore out/test-signing.jks -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 3650 -dname "CN=Dendrila Visio Test" -noprompt
  export DENDRILA_KEYSTORE="$PWD/out/test-signing.jks" DENDRILA_KEY_ALIAS=androiddebugkey DENDRILA_KEY_PASSWORD=android DENDRILA_STORE_PASSWORD=android
fi
"$BT/apksigner" sign --ks "$DENDRILA_KEYSTORE" --ks-key-alias "$DENDRILA_KEY_ALIAS" --ks-pass env:DENDRILA_STORE_PASSWORD --key-pass env:DENDRILA_KEY_PASSWORD --out "$APK" out/aligned.apk
"$BT/apksigner" verify --verbose --print-certs "$APK" | tee out/signature.txt
CERT=$(sed -n 's/^Signer #1 certificate SHA-256 digest: //p' out/signature.txt)
[[ "$CERT" =~ ^[a-f0-9]{64}$ ]]
if [[ -n "${DENDRILA_EXPECTED_CERT:-}" ]]; then [[ "$CERT" == "$DENDRILA_EXPECTED_CERT" ]] || { echo "Unexpected signing certificate"; exit 1; }; fi
"$BT/aapt2" dump badging "$APK" | tee out/badging.txt
grep -Fq "versionCode='$VERSION_CODE' versionName='$VERSION_NAME'" out/badging.txt
(cd out && sha256sum dendrila-visio.apk > android-SHA256SUMS.txt && sha256sum -c android-SHA256SUMS.txt)
export VERSION_NAME VERSION_CODE CERT
python3 - <<'PYMETA'
import hashlib,json,os,pathlib
p=pathlib.Path("out/dendrila-visio.apk")
meta={"version":os.environ["VERSION_NAME"],"versionCode":int(os.environ["VERSION_CODE"]),"applicationId":"org.lepotager.dendrila.visio","sha256":hashlib.sha256(p.read_bytes()).hexdigest(),"certificateSha256":os.environ["CERT"],"bytes":p.stat().st_size,"sourceCommit":os.environ.get("GITHUB_SHA",""),"testSigning":os.environ.get("DENDRILA_REQUIRE_RELEASE_KEY","0")!="1"}
pathlib.Path("out/android-release.json").write_text(json.dumps(meta,indent=2)+"\n")
PYMETA
