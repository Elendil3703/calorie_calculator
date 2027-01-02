#!/bin/bash
# 用法：bash run-mac.sh <名字=git版本>...   例：bash run-mac.sh old=2897e53
set -e; cd "$(dirname "$0")"
for kv in "$@"; do python3 make.py "${kv#*=}" "${kv%%=*}"; done
[ wk -nt wk.swift ] || swiftc -O -swift-version 5 wk.swift -o wk
