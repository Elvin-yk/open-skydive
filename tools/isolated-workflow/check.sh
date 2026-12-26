#!/bin/sh
set -eu
cd "$(dirname "$0")"
for scenario in normal stop limit duplicate display-loss lost-result restart; do
  sh run.sh "$scenario"
done
