#!/bin/bash
# JDK 21 and Android SDK API 36. Keep the signing directory for upgrades.
set -euo pipefail
cd "$(dirname "$0")"
export PATH="${JAVA_HOME:?}/bin:${BUILD_TOOLS:?}:$PATH"
sdk=${ANDROID_JAR:?}
keys=../data/android-signing
out="$PWD/out"
umask 077
mkdir -p "$keys" "$out"
tmp=$(mktemp -d "$out/work.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir "$tmp/classes"
aapt2 compile --dir res -o "$tmp/res.zip"
mkdir "$tmp/assets"
cp ../public/{index.html,app.js,schedule.js,styles.css,favicon.svg,hills.svg} "$tmp/assets/"
mkdir "$tmp/assets/lib"
cp ../lib/{budget,domain}.js "$tmp/assets/lib/"
aapt2 link -A "$tmp/assets" -I "$sdk" --manifest AndroidManifest.xml "$tmp/res.zip" -o "$tmp/base.apk"
javac -source 8 -target 8 -bootclasspath "$sdk:$BUILD_TOOLS/core-lambda-stubs.jar" -encoding UTF-8 -d "$tmp/classes" src/*.java
d8 --lib "$sdk" --min-api 26 --output "$tmp" "$tmp"/classes/app/khaata/personal/*.class
(cd "$tmp" && zip -q base.apk classes.dex)
zipalign -f 4 "$tmp/base.apk" "$tmp/aligned.apk"
if [[ ! -e "$keys/release.p12" && ! -e "$keys/release.password" ]]; then
  openssl rand -hex 32 > "$keys/release.password"
  keytool -genkeypair -keystore "$keys/release.p12" -storetype PKCS12 -storepass:file "$keys/release.password" -alias khaata -keyalg RSA -keysize 3072 -validity 12000 -dname 'CN=Khaata Personal'
fi
apksigner sign --ks "$keys/release.p12" --ks-pass "file:$keys/release.password" --ks-key-alias khaata --v4-signing-enabled false --out "$tmp/Khaata.apk" "$tmp/aligned.apk"
apksigner verify --verbose "$tmp/Khaata.apk"
zipalign -c 4 "$tmp/Khaata.apk"
mv "$tmp/Khaata.apk" "$out/Khaata.apk"
shasum -a 256 "$out/Khaata.apk"
