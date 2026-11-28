#!/usr/bin/env bash
# 生成可交付外部审计的源码包
# ---------------------------------------------------------------------------
# 产出：artifacts/aeroflow-sky-audit-<commit>-<date>.tar.gz
#       同目录下 .sha256 校验和 + MANIFEST.txt 文件清单
#
# 设计取舍：
#   · 用 `git archive` 而不是 `tar czf .` —— 只打包已提交的内容，
#     不会把 node_modules / dist / .cache / 临时文件混进去
#   · 单独附 MANIFEST.txt（含每个文件的 sha256），审计者可以逐文件核对
#   · 数据文件（3.3 MB 风场）包含在内，审计者不需要联网重烘焙
#
# 用法：
#   bash scripts/make-audit-bundle.sh [输出目录]
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"
OUT="${1:-$ROOT/artifacts}"

COMMIT=$(git rev-parse --short HEAD)
DATE=$(date -u +%Y%m%d)
NAME="aeroflow-sky-audit-${COMMIT}-${DATE}"

mkdir -p "$OUT"

echo "[bundle] commit=$COMMIT date=$DATE"
echo "[bundle] 生成 $NAME.tar.gz ..."

# 只打包已跟踪的文件（git archive 天然排除 ignore 内容）
git archive --format=tar --prefix="$NAME/" HEAD | gzip -9 > "$OUT/$NAME.tar.gz"

# 校验和
( cd "$OUT" && sha256sum "$NAME.tar.gz" > "$NAME.tar.gz.sha256" )

# 文件清单（含每个文件的 sha256，供审计者逐个核对）
MANIFEST="$OUT/$NAME-MANIFEST.txt"
{
  echo "AeroFlow Sky — 审计包文件清单"
  echo "commit: $(git rev-parse HEAD)"
  echo "date:   $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "files:  $(git ls-files | wc -l)"
  echo
  printf "%-64s %10s  %s\n" "FILE" "BYTES" "SHA256"
  printf '%.0s-' {1..110}; echo
  while IFS= read -r f; do
    [ -f "$f" ] || continue
    sz=$(wc -c < "$f")
    h=$(sha256sum "$f" | cut -d' ' -f1)
    printf "%-64s %10s  %s\n" "$f" "$sz" "$h"
  done < <(git ls-files)
} > "$MANIFEST"

SIZE=$(du -h "$OUT/$NAME.tar.gz" | cut -f1)
echo "[bundle] 完成"
echo "  包体:   $OUT/$NAME.tar.gz  ($SIZE)"
echo "  校验:   $OUT/$NAME.tar.gz.sha256"
echo "  清单:   $MANIFEST"
echo
echo "审计者验证方式："
echo "  sha256sum -c $NAME.tar.gz.sha256"
echo "  tar tzf $NAME.tar.gz | head"
