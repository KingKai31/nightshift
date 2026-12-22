#!/usr/bin/env bash
# One-time setup on Ubuntu (WSL2 or VM). Pinned versions, checksums verified. Installs under ~/ns.
set -euo pipefail
NS=${NS_HOME:-$HOME/ns}; mkdir -p "$NS"/{bin,dl,tfmirror}
cd "$NS/dl"
need() { command -v "$1" >/dev/null || { echo "missing $1: sudo apt-get install -y $2"; exit 1; }; }
need curl curl; need git git; need python3 python3
# Node 22 (Omega needs >= 22.18)
if ! node -v 2>/dev/null | grep -qE '^v2[2-9]'; then
  V=v22.23.5; curl --proto '=https' --tlsv1.2 -fsSLO https://nodejs.org/dist/$V/node-$V-linux-x64.tar.xz
  curl --proto '=https' --tlsv1.2 -fsSL https://nodejs.org/dist/$V/SHASUMS256.txt | grep " node-$V-linux-x64.tar.xz" | sha256sum -c
  tar -xJf node-$V-linux-x64.tar.xz -C "$NS" && ln -sf "$NS/node-$V-linux-x64/bin/"{node,npm,npx} "$NS/bin/"
fi
# Terraform 1.17.3
if [ ! -x "$NS/bin/terraform" ]; then
  curl --proto '=https' --tlsv1.2 -fsSLO https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_linux_amd64.zip
  curl --proto '=https' --tlsv1.2 -fsSL https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_SHA256SUMS | grep linux_amd64 | sha256sum -c
  python3 -c "import zipfile,sys;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" terraform_1.17.3_linux_amd64.zip "$NS/bin"; chmod +x "$NS/bin/terraform"
fi
# Provider mirror (offline plans)
for p in aws:4.67.0 null:3.2.3 archive:2.7.1 random:3.6.3 tls:4.0.6; do
  n=${p%%:*}; v=${p##*:}; d="$NS/tfmirror/registry.terraform.io/hashicorp/$n"; f="terraform-provider-${n}_${v}_linux_amd64.zip"
  mkdir -p "$d"; [ -f "$d/$f" ] && continue
  curl --proto '=https' --tlsv1.2 -fsSL -o "$d/$f" "https://releases.hashicorp.com/terraform-provider-$n/$v/$f"
  (cd "$d" && curl --proto '=https' --tlsv1.2 -fsSL "https://releases.hashicorp.com/terraform-provider-$n/$v/terraform-provider-${n}_${v}_SHA256SUMS" | grep linux_amd64 | sha256sum -c)
done
# Checkov + moto, pinned
# no sudo: venv without ensurepip, then pip from the official bootstrap script
if [ ! -x "$NS/py/bin/checkov" ]; then
  python3 -m venv "$NS/py" 2>/dev/null || { rm -rf "$NS/py"; python3 -m venv --without-pip "$NS/py"; curl --proto '=https' --tlsv1.2 -fsSL https://bootstrap.pypa.io/get-pip.py -o get-pip.py; "$NS/py/bin/python" get-pip.py -q; }
  "$NS/py/bin/pip" install -q checkov==3.4.15 "moto[server]==5.2.7"
fi
# Tirion CLI (no install.sh): tarball + manifest checksum
if [ ! -x "$NS/tirion/tirion" ]; then
  T=v0.6.0.998; A=tirion-x86_64-unknown-linux-musl.tar.gz
  curl --proto '=https' --tlsv1.2 -fsSLO https://github.com/tirioncode/tirion/releases/download/$T/$A
  echo "969034cf976495e94c11c7002a63bd29dd73b06be72c6cf5c3603996d15c5943  $A" | sha256sum -c
  mkdir -p "$NS/tirion" && tar -xzf $A -C "$NS/tirion"
fi
echo "export PATH=$NS/bin:$NS/py/bin:$NS/tirion:\$PATH NS_TF_MIRROR=$NS/tfmirror NS_CHECKOV=$NS/py/bin/checkov NS_MOTO=$NS/py/bin/moto_server NS_TIRION=$NS/tirion/tirion" > "$NS/env.sh"
echo "setup done. source $NS/env.sh"
