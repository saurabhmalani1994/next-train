#!/bin/bash
# Usage: sign.sh <unsigned.apk> <signed.apk>
# With KEYSTORE_BASE64, KEYSTORE_PASSWORD, KEY_ALIAS and CERT_SHA256 set, signs with that key and checks that
# the certificate is the recorded one. With none of them, signs with a throwaway key that is then deleted.
set -euo pipefail
umask 077

sdk=${ANDROID_HOME:-}/build-tools
tools=$( [ -d "$sdk" ] && ls -d "$sdk"/*/ | sort -V | tail -1 || true )
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

own=
if [ -n "${KEYSTORE_BASE64:-}${KEYSTORE_PASSWORD:-}${KEY_ALIAS:-}${CERT_SHA256:-}" ]; then
  own=1
  # A half-finished setup must not quietly produce a test build.
  for name in KEYSTORE_BASE64 KEYSTORE_PASSWORD KEY_ALIAS CERT_SHA256; do
    [ -n "${!name:-}" ] || { echo "ANDROID_$name is missing. See packages/android/README.md." >&2; exit 1; }
  done
  printf %s "$KEYSTORE_BASE64" | base64 --decode > "$dir/key.jks"
  echo "Signing with the owner's key."
else
  KEYSTORE_PASSWORD=android KEY_ALIAS=test
  keytool -genkeypair -keystore "$dir/key.jks" -storepass android -alias test -keyalg RSA -keysize 2048 \
    -validity 10000 -dname "CN=Train Time test build" 2>/dev/null
  echo "Test build, signed with a throwaway key: this APK cannot be updated, only replaced."
fi

export KEYSTORE_PASSWORD
"${tools}zipalign" -f -p 4 "$1" "$dir/aligned.apk"
"${tools}apksigner" sign --ks "$dir/key.jks" --ks-key-alias "$KEY_ALIAS" --ks-pass env:KEYSTORE_PASSWORD \
  --out "$dir/signed.apk" "$dir/aligned.apk"
"${tools}apksigner" verify --print-certs "$dir/signed.apk" | tee "$dir/certs"

if [ -n "$own" ]; then
  plain() { tr -d ': \n' | tr a-f A-F; }
  signed=$(sed -n 's/.*certificate SHA-256 digest: //p' "$dir/certs" | sort -u | plain)
  [ "$signed" = "$(printf %s "$CERT_SHA256" | plain)" ] || {
    echo "Signed by a different key than ANDROID_CERT_SHA256 records. Phones would refuse this update." >&2; exit 1; }
fi
mv "$dir/signed.apk" "$2"
chmod 644 "$2"
