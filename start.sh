#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "ملاحظة: ffmpeg غير مثبت. سيعمل التحميل بالجودات المدمجة، وثبّت ffmpeg لدمج 1080p/4K وتحويل MP3."
fi

PORT="${PORT:-8000}"
echo "تشغيل موقع نقرة على المنفذ ${PORT} ..."
exec python3 -m uvicorn app:app --host 0.0.0.0 --port "${PORT}"
