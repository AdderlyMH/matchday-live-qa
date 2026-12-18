#!/bin/sh
# The Linux side of the iOS overlay mutation runs (phase 7B, docs/adr/0015):
# applies each patch f to k in turn, runs `npm run ios:test` (the core, the
# network layer and the app's model, on Linux in Docker), lists the failed
# tests from the JUnit, and reverts the patch, also on failure. What this
# cannot see (the SwiftUI views, the UI tests, the parity comparer on iOS
# traces) runs only on the macOS runner: Actions > CI > Run workflow with
# ios_mutation set (ios/README.md).
#
#   sh ios/mutations/run-linux.sh            # f to k
#   sh ios/mutations/run-linux.sh g j        # some
set -u
root="$(git rev-parse --show-toplevel)"
cd "$root"
ids="${*:-f g h i j k}"
out="reports/mutations/ios-overlay-v2-linux.md"
mkdir -p reports/mutations
{
  echo "# iOS overlay v2 mutations: the Linux model tests (npm run ios:test)"
  echo
  echo "| id | regression | Linux tests | failed tests |"
  echo "| --- | --- | --- | --- |"
} > "$out"
for id in $ids; do
  patch=$(ls ios/mutations/"$id"-*.patch)
  what=$(sed -n '1p' "$patch")
  git apply "$patch"
  trap 'git apply -R "$patch"' EXIT
  if npm run ios:test > "reports/mutations/ios-$id-linux.log" 2>&1; then status=pass; else status=fail; fi
  failed=$(grep -h -B1 "<failure" reports/junit/ios-core/*.xml reports/junit/ios-app-linux/*.xml 2>/dev/null \
    | sed -n 's/.*classname="\([^"]*\)" name="\([^"]*\)".*/\1.\2/p' | sort -u | tr '\n' ' ')
  if [ "$status" = fail ] && [ -z "$failed" ]; then
    failed="(no failed test: build or coverage failure, see reports/mutations/ios-$id-linux.log)"
  fi
  git apply -R "$patch"
  trap - EXIT
  echo "| $id | $what | $status | $failed |" >> "$out"
  echo "mutation $id: linux $status $failed"
done
echo "results: $out"
