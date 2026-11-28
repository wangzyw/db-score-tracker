#!/bin/bash
echo "=== 启动 IIDX 成绩识图存分 Web 服务 ==="
cd "$(dirname "$0")"
python3 server/main.py
