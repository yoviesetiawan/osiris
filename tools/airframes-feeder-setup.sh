#!/usr/bin/env bash
# airframes.io feeder setup — ACARS + VDL Mode 2
# Target: Debian/Ubuntu (Raspberry Pi OS, any Linux box) with TWO RTL-SDR dongles.
# Dongle 0 → ACARS (~130 MHz), Dongle 1 → VDL2 (~136 MHz). One dongle cannot cover
# both bands at once (~7 MHz apart exceeds the ~2.4 MHz RTL bandwidth).
# Run: sudo bash airframes-feeder-setup.sh
set -euo pipefail

ACARS_IDENT="${ACARS_IDENT:-YS-TALO-ACARS}"
VDL_IDENT="${VDL_IDENT:-YS-BBBB-VDL}"
ACARS_FREQS="131.550 130.025 130.425 130.450"
VDL_FREQS="136.650 136.800 136.900 136.975"

if [[ "$(uname -s)" == "Darwin" ]] || ! command -v apt-get >/dev/null; then
  echo "This script targets Debian/Ubuntu (incl. Raspberry Pi OS) with apt-get." >&2
  echo "Run it on the machine where the RTL-SDR dongles are plugged in, not a Mac." >&2
  exit 1
fi

apt-get update
apt-get install -y rtl-sdr librtlsdr-dev libusb-1.0-0-dev build-essential cmake git pkg-config libasound2-dev

# acarsdec and vdlm2dec are packaged on recent Debian/Ubuntu; fall back to source.
if ! command -v acarsdec >/dev/null; then
  apt-get install -y acarsdec || {
    git clone --depth 1 https://github.com/TLeconte/acarsdec /tmp/acarsdec
    cmake -S /tmp/acarsdec -B /tmp/acarsdec/build -DCMAKE_BUILD_TYPE=Release
    cmake --build /tmp/acarsdec/build -j"$(nproc)"
    install -m 0755 /tmp/acarsdec/build/acarsdec /usr/local/bin/acarsdec
  }
fi
if ! command -v vdlm2dec >/dev/null; then
  apt-get install -y vdlm2dec || {
    git clone --depth 1 https://github.com/TLeconte/vdlm2dec /tmp/vdlm2dec
    cmake -S /tmp/vdlm2dec -B /tmp/vdlm2dec/build -DCMAKE_BUILD_TYPE=Release
    cmake --build /tmp/vdlm2dec/build -j"$(nproc)"
    install -m 0755 /tmp/vdlm2dec/build/vdlm2dec /usr/local/bin/vdlm2dec
  }
fi

# Blacklist the DVB-T driver so it doesn't grab the dongles.
cat >/etc/modprobe.d/no-rtl.conf <<'EOF'
blacklist dvb_usb_rtl28xxu
blacklist rtl2832
blacklist rtl2830
EOF

# Count dongles — two feeds need two devices.
NDEV=$(rtl_sdr 2>/dev/null | grep -c 'Found Rafael' || true)
echo "Detected RTL-SDR dongles: ${NDEV}"
if [ "${NDEV}" -lt 2 ]; then
  echo "WARN: fewer than 2 dongles found — plug the second one before enabling the VDL feed."
fi

cat >/etc/systemd/system/airframes-acars.service <<EOF
[Unit]
Description=Airframes ACARS feeder (${ACARS_IDENT})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/env acarsdec -v -o 4 -i ${ACARS_IDENT} -j feed.airframes.io:5550 -r 0 ${ACARS_FREQS}
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF

cat >/etc/systemd/system/airframes-vdl.service <<EOF
[Unit]
Description=Airframes VDL2 feeder (${VDL_IDENT})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=/usr/bin/env vdlm2dec -v -J -i ${VDL_IDENT} -j feed.airframes.io:5555 -r 1 ${VDL_FREQS}
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now airframes-acars.service
if [ "${NDEV}" -ge 2 ]; then
  systemctl enable --now airframes-vdl.service
fi

echo
echo "Done. Check status:"
echo "  journalctl -u airframes-acars -f"
echo "  journalctl -u airframes-vdl -f"
echo "Stations appear under your Airframes account as ${ACARS_IDENT} / ${VDL_IDENT}."
