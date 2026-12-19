#!/bin/sh
# Applies exactly one mutation patch from ios/mutations/ (docs/adr/0012):
#
#   sh ios/scripts/apply-mutation.sh <id>        id is a to e (phase 4C) or f to k (overlay v2, phase 7B)
#   sh ios/scripts/apply-mutation.sh --check     git apply --check of every patch, nothing applied
#
# Each patch puts one known bug into the app or the core. CI applies one with
# a workflow_dispatch run (input ios_mutation) before building, and the
# ios-e2e job is then expected to FAIL: the failure is the proof that the UI
# tests catch the bug. Runs from any folder; changes only the working tree.
set -eu

root="$(git rev-parse --show-toplevel)"
dir="$root/ios/mutations"

if [ "${1:-}" = "--check" ]; then
  count=0
  for patch in "$dir"/*.patch; do
    git -C "$root" apply --check "$patch"
    echo "apply-mutation: $(basename "$patch") applies cleanly"
    count=$((count + 1))
  done
  if [ "$count" -ne 11 ]; then
    echo "apply-mutation: expected 11 patches in $dir, found $count" >&2
    exit 1
  fi
  exit 0
fi

id="${1:-}"
case "$id" in
  a | b | c | d | e | f | g | h | i | j | k) ;;
  *)
    echo "usage: apply-mutation.sh <a|b|c|d|e|f|g|h|i|j|k> | --check" >&2
    exit 2
    ;;
esac

set -- "$dir/$id"-*.patch
if [ "$#" -ne 1 ] || [ ! -f "$1" ]; then
  echo "apply-mutation: expected exactly one patch $dir/$id-*.patch" >&2
  exit 1
fi
patch="$1"

git -C "$root" apply --check "$patch"
git -C "$root" apply "$patch"
echo "apply-mutation: applied $(basename "$patch")"
sed -n '1p' "$patch"
git -C "$root" diff --stat
