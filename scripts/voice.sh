#!/usr/bin/env bash
# The narrator is heard: robots play the website build and the sound of every line is measured (test/ui/voice.js).
#   scripts/voice.sh [1|2|all]   half of the games, or all of them. Needs dist/ (built here if it isn't there).
# One half at a time: on a computer that is too busy the sound output itself stands still. CI gives each its own machine.
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
source test/kit/containers.sh
[ -f dist/host.html ] || { mkdir -p dist; in_node cabin-fever 'node tools/build-pages.js /out' -v "$ROOT/dist":/out:z; }
ONE=quiplash,cah,fibbage,trivia,closest,majority,mostlikely,imposter
TWO=crush,twotruths,deepend,telephone,storm,minigames,lantern,looncall
hear() { in_playwright cabin-fever test/ui 'node /pw/ui/voice.js' ${VOICE_ARGS:-} -e DIST=/dist -e AT_ONCE=2 -e VOICE_GAMES="$1" -v "$ROOT/dist":/dist:z; }
case "${1:-all}" in
  1) hear "$ONE" ;;
  2) hear "$TWO" ;;
  *) hear "$ONE"; hear "$TWO" ;;
esac
