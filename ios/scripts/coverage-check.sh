#!/bin/sh
# Fails when line coverage of the MatchdayCore sources is under the minimum.
# Runs where the Swift toolchain is (the swift:6.3.3 image locally and in CI),
# after `swift test --enable-code-coverage`, from ios/Core:
#
#   sh ../scripts/coverage-check.sh [scratch path] [minimum percent]
#
# It reads the profile SwiftPM wrote with llvm-cov (part of the toolchain), so
# it needs nothing else. Only Sources/MatchdayCore counts: tests and fakes do not.
set -eu

scratch="${1:-.build}"
minimum="${2:-90}"

codecov_json="$(swift test --scratch-path "$scratch" --show-codecov-path)"
profdata="$(dirname "$codecov_json")/default.profdata"
bin_dir="$(swift build --scratch-path "$scratch" --show-bin-path)"
binary="$bin_dir/MatchdayCorePackageTests.xctest"
# On macOS the test binary sits inside a bundle.
if [ -d "$binary" ]; then binary="$binary/Contents/MacOS/MatchdayCorePackageTests"; fi
llvm_cov="llvm-cov"
if command -v xcrun >/dev/null 2>&1; then llvm_cov="xcrun llvm-cov"; fi

if [ ! -f "$profdata" ]; then
  echo "coverage-check: no profile at $profdata (run swift test --enable-code-coverage first)" >&2
  exit 1
fi

report="$($llvm_cov report "$binary" -instr-profile="$profdata" "$(pwd)/Sources/MatchdayCore")"
echo "$report"

# TOTAL  regions missed cover  functions missed executed  lines missed cover  [branches missed cover]
echo "$report" | awk -v min="$minimum" '
  $1 == "TOTAL" {
    lines = $8; missed = $9; found = 1
    pct = lines > 0 ? (lines - missed) * 100 / lines : 0
    printf "coverage-check: MatchdayCore lines %.2f%% (%d of %d), minimum %s%%\n", pct, lines - missed, lines, min
    if (pct + 0 < min + 0) { print "coverage-check: FAILED: line coverage under the minimum"; exit 1 }
  }
  END { if (!found) { print "coverage-check: no TOTAL line in the llvm-cov report"; exit 1 } }
'
