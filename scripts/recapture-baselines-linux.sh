#!/bin/bash
# Recapture Chrome reftest baselines inside a Linux container so they match
# the CI environment. Baselines captured on macOS (or even on a Debian-based
# image) differ in font rasterisation and fail the CI diff — seen 2026-11-04
# with zindex-z-index21 and filter-svg-reference, first across OSes
# (macOS vs Ubuntu, 50/5032 px) then across distros (Debian ARM vs Ubuntu
# x86, 2/144 px). The container must therefore be the SAME distro and
# architecture family as the runner, and fonts must come from Playwright's
# own `install --with-deps`, exactly like CI.
#
# Requirements: Docker (OrbStack on macOS works) for an amd64 container.
# Apple Silicon runs the amd64 image under emulation — slow but correct,
# which matters more than speed here: the runner is x86_64.
#
# Usage: bash scripts/recapture-baselines-linux.sh
set -euo pipefail
cd "$(dirname "$0")/.."

IMAGE=html2canvas-pro-recapture
# Keep the dependency layer independent of the working tree. The image
# never sees the host installation, the Git directory or local credentials.
context=$(mktemp -d "${TMPDIR:-/tmp}/html2canvas-recapture.XXXXXXXX")
trap 'rm -rf -- "$context"' EXIT
cp package.json pnpm-lock.yaml "$context/"
cp -R patches "$context/"

# Match the CI runner exactly: ubuntu 24.04 on x86_64. Node 24 comes from
# NodeSource; everything else (browser libs, font packages) is installed by
# `playwright install --with-deps` inside the container, the same command
# the workflow runs.
cat > "$context/Dockerfile" <<'DOCKERFILE'
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates curl gnupg bash \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && corepack enable \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /work
ENV CI=true SKIP_PREPARE=true
COPY . .
RUN corepack pnpm install --frozen-lockfile
RUN corepack pnpm exec playwright install --with-deps chromium && rm -rf /var/lib/apt/lists/*
DOCKERFILE
docker build --platform linux/amd64 -t "$IMAGE" "$context"

# Stream the working sources into an ephemeral container. Keep build logs
# on stderr so stdout contains only a complete tar archive of the captures.
# Extract on the host to preserve file ownership, including on Linux.
COPYFILE_DISABLE=1 tar --format=ustar -cf - src tests scripts demo rolldown.config.ts tsconfig.json tsconfig.build.json |
    docker run --rm -i --platform linux/amd64 --shm-size=1g "$IMAGE" bash -euo pipefail -c '
        tar -xf -
        corepack pnpm build >&2
        corepack pnpm prebrowser >&2
        corepack pnpm reftests:pw -- --browser=chromium >&2
        tar -C tmp/reftests -cf - .
    ' > "$context/captures.tar"

mkdir -p tmp/reftests
tar -C tmp/reftests -xf "$context/captures.tar"
echo
echo "Captures written to tmp/reftests/. Copy the ones you want as baselines:"
echo "  cp 'tmp/reftests/<test>!Chrome.png' tests/results/"
