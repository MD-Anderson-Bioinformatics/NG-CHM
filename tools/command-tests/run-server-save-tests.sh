#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$0")/../.."

: "${TOMCAT_CLASSPATH:?Set TOMCAT_CLASSPATH to the Tomcat 9 embed core and annotations API jars}"
work=$(mktemp -d "${TMPDIR:-$PWD}/ngchm-save-test.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/classes"

src=NGCHM/src/mda/ngchm
servlets=("$src/servlet/SaveMapProperties.java" "$src/servlet/ZippedMap.java" "$src/servlet/GetDescriptor.java" "$src/servlet/GetTile.java")
java_flags=()
if [[ ${1:-} == --baseline ]]; then
  # The pre-fix servlets hard-code a data directory. Redirect only that
  # constant in scratch copies so the RED run never touches deployed maps.
  for i in "${!servlets[@]}"; do
    file="$work/$(basename -- "${servlets[$i]}")"
    git show "69c76444:${servlets[$i]}" | python3 -c '
import json, pathlib, sys
source = sys.stdin.read()
old = '\''"/NGCHMProto"'\''
assert source.count(old) == 1
pathlib.Path(sys.argv[1]).write_text(source.replace(old, json.dumps(sys.argv[2])))
' "$file" "$work/maps"
    servlets[$i]="$file"
  done
  java_flags+=(-Dngchm.test.baseline=true)
  shift
else
  servlets+=("$src/servlet/DescriptorStore.java")
fi

lib=NGCHM/WebContent/WEB-INF/lib
classpath="$TOMCAT_CLASSPATH:$lib/json-simple-1.1.1.jar:$lib/pdfbox-app-2.0.4.jar"
javac --release 11 -encoding UTF-8 -cp "$classpath" -d "$work/classes" \
  "$src/datagenerator/ImportConstants.java" "${servlets[@]}" tools/command-tests/ServerSaveTest.java
java "${java_flags[@]}" -Djava.io.tmpdir="$work" -Duser.home="$work" -cp "$work/classes:$classpath" mda.ngchm.servlet.ServerSaveTest "$work" "$@"
