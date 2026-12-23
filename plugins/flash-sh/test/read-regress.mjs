#!/usr/bin/env node
// read 逐行读取回归（0.1.0 在 Windows 上的 P1：管道 / here-string / heredoc 里 read 只读到第一行）。
// 直接跑一个 flash-sh 可执行文件，每条用例分别以「脚本文件」和「-c 字符串」两种方式执行，逐字比对 stdout 与退出码。
// 期望输出取自 bash 5.2。CI 的 windows-latest job 用它直接跑 vendor 里的 flash-sh.exe。
//   node test/read-regress.mjs [flash-sh 可执行文件]      （默认 FLASH_SH_TEST_BIN，再默认 vendor/win32-x64/flash-sh.exe）
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.resolve(process.argv[2] || process.env.FLASH_SH_TEST_BIN || path.join(here, "..", "vendor", "win32-x64", "flash-sh.exe"));
if (!fs.existsSync(bin)) {
  console.log("read 回归：跳过（找不到 " + bin + "）");
  process.exit(process.env.FLASH_SH_REQUIRE_BIN === "1" ? 1 : 0);
}

const CASES = [
  // 1.1.3–1.1.4：整条命令与脚本文件都要保留逐行解析和内置工具的新行为。
  ["alias 按行展开", "shopt -s expand_aliases\nalias greet='echo hello'\ngreet world", "hello world\n"],
  ["grep -P 前后断言", "printf 'id=42;\\nid=7,\\n' | grep -oP '(?<=id=)[0-9]+(?=;)'", "42\n"],
  ["awk 按键排序", 'awk \'BEGIN {a["b"]=1; a["a"]=2; PROCINFO["sorted_in"]="@ind_str_asc"; for (i in a) print i, a[i]}\'', "a 2\nb 1\n"],
  // 1.1.0–1.1.2 修复与新特性（xargs -P 并发、grep 反向引用、awk 时间/位运算/FPAT/-0.0/空匹配、sed r/W/R、diff -c/-s/-I、jq 数组/字符串过滤器、流式 < <(cmd) 与 readonly read）
  ["xargs -P4 真并发输出完整", "printf 'a\\nb\\nc\\nd\\n' | xargs -P4 -n1 echo | sort", "a\nb\nc\nd\n"],
  ["grep -E 支持反向引用与 POSIX 最左最长", "printf 'aba\\nabba\\n' | grep -E '(.)\\1'; printf 'abcdef\\n' | grep -oE 'ab|abcd'", "abba\nabcd\n"],
  ["awk 支持 strftime / 位运算 / FPAT / -0.0 与空匹配 gsub", `awk 'BEGIN{z=-0.0; s="ab"; n=gsub(/x*/,"-",s); print strftime("%Y-%m-%d",0,1), and(6,3), or(4,1), sprintf("%.1f",z), n, s}'; printf 'a,"b,c",d\\n' | awk 'BEGIN{FPAT="[^,]+|\\"[^\\"]+\\""} {print NF, $2}'`, "1970-01-01 2 5 -0.0 3 -a-b-\n3 \"b,c\"\n"],
  ["sed 支持 r /dev/stdin 与 W / R", `d=$(mktemp -d) && printf 'a\\nb\\n' > "$d/in" && printf 'x\\ny\\n' | sed '1r /dev/stdin' "$d/in" && sed -n "1W $d/out" "$d/in" && cat "$d/out"; rm -rf "$d"`, "a\nx\ny\nb\na\n"],
  ["diff 支持 -s 与 -I 忽略匹配行", `d=$(mktemp -d) && printf '# ts1\\nhello\\n' > "$d/a" && printf '# ts2\\nhello\\n' > "$d/b" && diff -s -I '^#' "$d/a" "$d/b" >/dev/null && echo same; rm -rf "$d"`, "same\n"],
  ["jq 内置支持 sort_by / group_by / startswith / split / join", `FLASH_SH_JQ=builtin jq -c 'sort_by(.k) | map(.v) | join(",")' <<< '[{"k":2,"v":"b"},{"k":1,"v":"a"}]'; FLASH_SH_JQ=builtin jq -c 'startswith("fl")' <<< '"fl-bash"'`, "\"a,b\"\ntrue\n"],
  ["流式 < <(cmd) 支持 read -t 实时超时", `read -r -t 0.05 x < <(sleep 0.3); echo "rc=$? x=[$x]"`, "rc=142 x=[]\n"],
  ["read 只读变量非末尾返回 2、末尾返回 1", `readonly RO=keep; printf '1 2\\n' | { read RO b 2>/dev/null; echo "rc1=$? ro=$RO b=$b"; }; printf '1\\n' | { read RO 2>/dev/null; echo "rc2=$? ro=$RO"; }`, "rc1=2 ro=keep b=\nrc2=1 ro=keep\n"],
  // 1.0.10 修复与新特性（xargs 命令行预算切批、awk gawk 扩展、sed F、mv -b -S、jq 重复 --arg）
  ["xargs 自动按命令行预算分批处理大输入", "seq 1 8000 | xargs echo | wc -w", "8000\n"],
  ["awk 支持 gensub / strtonum / asort", `awk 'BEGIN{a[1]="b"; a[2]="a"; asort(a); print gensub(/x/,"Y","g","x1x"), strtonum("0x10"), a[1] a[2]}'`, "Y1Y 16 ab\n"],
  ["awk 支持 BEGINFILE / ENDFILE", `d=$(mktemp -d) && printf 'hi\\n' > "$d/f" && awk 'BEGINFILE{c++} {print c ":" $0} ENDFILE{print "end:" c}' "$d/f"; rm -rf "$d"`, "1:hi\nend:1\n"],
  ["sed 支持 GNU F 输出文件名", `d=$(mktemp -d) && printf 'ok\\n' > "$d/a.txt" && sed -n '1F' "$d/a.txt" | awk -F/ '{print $NF}'; rm -rf "$d"`, "a.txt\n"],
  ["mv -b -S 备份已有目标文件", `d=$(mktemp -d) && printf 'old\\n' > "$d/t" && printf 'new\\n' > "$d/s" && mv -b -S .bak "$d/s" "$d/t" && cat "$d/t" "$d/t.bak"; rm -rf "$d"`, "new\nold\n"],
  ["jq 重复 --arg 保持先声明优先", `FLASH_SH_JQ=builtin jq -n --arg a first --arg a second '$a'`, "\"first\"\n"],
  // 1.0.9 修复。1.0.8 在这组输入上的结果与 Git Bash 不同。
  ["[[ -R ]] 识别名称引用", "declare -n ref=answer; [[ -R ref ]] && echo nameref", "nameref\n"],
  ["sort -n 区分超过浮点精度的负整数", "printf '%s\\n' -9007199254740992 -9007199254740993 | sort -n", "-9007199254740993\n-9007199254740992\n"],
  ["awk 修改 FS 不重新划分当前记录", "printf 'a:b\\n' | awk '{FS=\":\"; print NF, $1}'", "1 a:b\n"],
  ["sed 的 i 命令在匹配行之前插入文本", "printf 'a\\nb\\n' | sed '/b/i before'", "a\nbefore\nb\n"],
  ["grep 关闭上下文组分隔符", "printf 'a\\nb\\nc\\nd\\ne\\nf\\n' | grep -A1 --no-group-separator -e '^a' -e '^e'", "a\nb\ne\nf\n"],
  ["split 按行轮转取第二组", "printf 'A\\nB\\nC\\nD\\n' | split -n r/2/2 -", "B\nD\n"],
  // 1.0.8：这四项在 1.0.6 上与 Git Bash 的输出不同。
  ["tee 支持 --output-error=exit", "printf abc | tee --output-error=exit", "abc"],
  ["cmp -n 接受十六进制字节数", "printf abc | cmp -n 0x1 - /dev/null 2>/dev/null; echo $?", "1\n"],
  ["base64 -w 接受前导空格和加号", "printf abcdef | base64 -w ' +4'", "YWJj\nZGVm\n"],
  ["printf -v 在首个 NUL 截断", "printf -v v 'a\\0b'; echo ${#v}", "1\n"],
  // 1.0.5 和 1.0.6 修复。三个用例在 1.0.4 上均失败。
  ["关联数组追加后保留后续键", "declare -A m=([k]=A); m+=([k]+=B [next]=C); echo \"${m[k]}|${m[next]}\"", "AB|C\n"],
  ["lastpipe 在函数内传递 return", "shopt -s lastpipe; f(){ echo A | return 7; echo bad; }; f; echo $?", "7\n"],
  ["管道内 head -c 后仍能读取剩余字节", "printf abcdef | { head -c 2; printf '|'; cat; }", "ab|cdef"],
  // 1.0.4：旧二进制在这三项上与 UTF-8 环境下的 Bash 不一致。
  ["UTF-8：read -n / -N 各取一个完整字符", "printf '中文abc\\n' | { read -r -n 1 a; read -r -N 1 b; read -r c; echo \"$a|$b|$c\"; }", "中|文|abc\n"],
  ["mapfile：回调逐行触发，-n 后保留剩余输入", "printf 'z\\nx\\ny\\n' | { mapfile -t -C 'echo' -c 1 -n 2 a; echo \"${a[*]}\"; cat; }", "0 z\n1 x\nz x\ny\n"],
  ["sed：0 地址范围可在首行结束", "printf 'first\\nsecond\\n' | sed '0,/first/d'", "second\n"],
  ["管道 | while read", `printf 'a\\nb\\n' | while read -r l; do echo "<$l>"; done; echo rc=$?`, "<a>\n<b>\nrc=0\n"],
  ["here-string <<< 循环", `while read -r l; do echo "$l"; done <<< $'x\\ny'; echo rc=$?`, "x\ny\nrc=0\n"],
  ["heredoc <<EOF 循环", `while read -r l; do echo "$l"; done <<EOF\nl1\nl2\nEOF\necho rc=$?`, "l1\nl2\nrc=0\n"],
  ["管道里连续 read 三次", `printf '1\\n2\\n3\\n' | { read -r a; read -r b; read -r c; echo "$a$b$c"; }`, "123\n"],
  ["seq | while read", `seq 1 5 | while read -r n; do echo $((n*2)); done`, "2\n4\n6\n8\n10\n"],
  ["awk 读 here-string", `awk '{print}' <<< $'x\\ny'`, "x\ny\n"],
  ["find | while read", `d=$(mktemp -d) && cd "$d" && touch f1 f2 f3 && find . -type f | sort | while read -r f; do echo "F:$f"; done; cd / && rm -rf "$d"`, "F:./f1\nF:./f2\nF:./f3\n"],
  ["管道：read 后 cat 读剩余", `printf 'h\\nb1\\nb2\\n' | { read -r hdr; echo "hdr=$hdr"; cat; }`, "hdr=h\nb1\nb2\n"],
  ["heredoc：read 后 cat 读剩余", `{ read -r a; echo "a=$a"; cat; } <<EOF\none\ntwo\nthree\nEOF`, "a=one\ntwo\nthree\n"],
  ["磁盘文件：两次 read 后 cat", `d=$(mktemp -d) && printf 'r1\\nr2\\nr3\\n' > "$d/t" && { read -r a; read -r b; echo "$a$b"; cat; } < "$d/t"; exec 3< "$d/t"; read -r x <&3; read -r y <&3; echo "$x/$y"; cat <&3; exec 3<&-; rm -rf "$d"`, "r1r2\nr3\nr1/r2\nr3\n"],
  ["管道：read -n / -d / 普通", `printf 'abcdef:ghi\\n' | { read -r -n 3 a; read -r -d : b; read -r c; echo "$a|$b|$c"; }`, "abc|def|ghi\n"],
  ["管道：read -t", `printf 'p\\nq\\n' | { read -r -t 5 a; read -r -t 5 b; echo "$a$b rc=$?"; }`, "pq rc=0\n"],
  ["管道：最后一行无换行", `printf 'a\\nlast' | { while read -r l; do echo "L:$l"; done; echo "tail:$l"; }`, "L:a\ntail:last\n"],
  ["管道：readarray", `printf 'x\\ny\\nz\\n' | { readarray -t arr; echo "\${#arr[@]}:\${arr[*]}"; }`, "3:x y z\n"],
  ["管道：3000 行", `seq 1 3000 | { n=0; s=0; while read -r v; do n=$((n+1)); s=$((s+v)); done; echo "$n $s"; }`, "3000 4501500\n"],
  // 0.1.2：下游第三轮报告 §6.2 的 4 条，加管道 peek 改造相关的边界
  ["子 shell 内管道读", `( printf 'a\\nb\\n' | while read -r l; do echo "<$l>"; done )`, "<a>\n<b>\n"],
  ["函数从管道读", `f(){ while read -r l; do echo "{$l}"; done; }; printf 'a\\nb\\n' | f`, "{a}\n{b}\n"],
  ["嵌套管道", `printf '1\\n2\\n' | while read -r a; do printf 'x\\ny\\n' | while read -r b; do echo -n "$a$b "; done; done; echo`, "1x 1y 2x 2y \n"],
  ["1 MB 单行：文件", `d=$(mktemp -d) && awk 'BEGIN{s="x"; while (length(s) < 1000000) s = s s; print substr(s, 1, 1000000)}' > "$d/big" && { read -r l; echo \${#l}; } < "$d/big"; rm -rf "$d"`, "1000000\n"],
  ["1 MB 单行：管道", `awk 'BEGIN{s="x"; while (length(s) < 1000000) s = s s; print substr(s, 1, 1000000)}' | { read -r l; echo \${#l}; }`, "1000000\n"],
  ["管道：read 后 head -n 1 读剩余", `printf 'a\\nb\\nc\\n' | { read -r x; head -n 1; echo "x=$x"; }`, "b\nx=a\n"],
  ["here-string：read 后 awk 读剩余", `{ read -r x; awk '{print "awk:" $0}'; echo "x=$x"; } <<< $'h1\\nh2\\nh3'`, "awk:h2\nawk:h3\nx=h1\n"],
  ["管道：read、cat、再 read", `printf '1\\n2\\n3\\n4\\n' | { read -r a; read -r b; cat; read -r c; echo "a=$a b=$b c=$c rc=$?"; }`, "3\n4\na=1 b=2 c= rc=1\n"],
  ["管道：同一管道两个 fd 交替读", `printf '1\\n2\\n3\\n4\\n' | { exec 3<&0; read -r a; read -r -u 3 b; read -r c; read -r -u 3 d; echo "$a$b$c$d"; }`, "1234\n"],
  ["管道：read 后 mapfile", `printf 'h\\n1\\n2\\n' | { read -r h; mapfile -t rest; echo "$h \${#rest[@]} \${rest[*]}"; }`, "h 2 1 2\n"],
  // 0.1.3：自建管道/文件延迟交还（read 不再每行向系统取）。以下确认交还时机：break 后别的命令读剩余、命令替换 / 流水线段 /
  // 子 shell / 函数 / eval 读同一 stdin、两个 fd 交替、mapfile、文件重定向后 applet 子进程接着读、大量行计数、lastpipe
  ["延迟交还：break 后 wc 读剩余", `seq 1 20000 | { while read -r l; do [ "$l" = 12345 ] && break; done; echo "l=$l"; wc -l | tr -d ' '; }`, "l=12345\n7655\n"],
  ["延迟交还：命令替换里 head 读 stdin", `seq 1 5 | { read -r a; x=$(head -n 2); read -r b; echo "$a|$x|$b"; }`, "1|2\n3|\n"],
  ["延迟交还：流水线段读父 stdin", `seq 1 6 | { read -r a; read -r b | cat; read -r c; { read -r d; echo "d=$d"; } | cat; read -r e; echo "$a$c$e"; }`, "d=4\n135\n"],
  ["延迟交还：子 shell / 函数 / eval / cat", `f(){ read -r fv; }; seq 1 9 | { read -r a; (read -r b; echo "sub=$b"); f; eval 'read -r e'; read -r g; echo "$a $fv $e $g"; cat; }`, "sub=2\n1 3 4 5\n6\n7\n8\n9\n"],
  ["延迟交还：管道与 heredoc 两个 fd 交替", `seq 1 6 | { while read -r a && read -r -u 3 b; do echo "$a:$b"; done 3<<EOF\nx\ny\nz\nEOF\ncat; }`, "1:x\n2:y\n3:z\n5\n6\n"],
  ["延迟交还：break 后 mapfile", `seq 1 10 | { while read -r l; do [ $l = 4 ] && break; done; mapfile -t r; echo "\${#r[@]} \${r[0]}"; }`, "6 5\n"],
  ["延迟交还：break 后 awk", `seq 1 10 | { while read -r l; do [ $l = 6 ] && break; done; awk '{s+=$1} END{print s}'; }`, "34\n"],
  ["延迟交还：文件 break 后 head 再 read", `d=$(mktemp -d) && seq 1 30000 > "$d/f" && { while read -r l; do [ "$l" = 23456 ] && break; done; head -n 1; read -r x; echo "x=$x"; } < "$d/f"; rm -rf "$d"`, "23457\nx=23458\n"],
  ["延迟交还：管道 20 万行计数", `seq 1 200000 | { n=0; s=0; while read -r v; do n=$((n+1)); s=$((s+v)); done; echo "$n $s"; }`, "200000 20000100000\n"],
  ["延迟交还：lastpipe", `shopt -s lastpipe; seq 1 5 | { read -r a; read -r b; }; echo "$a$b"`, "12\n"],
  ["延迟交还：read -t 不把已用的行当成新输入", `{ printf '1\\n'; sleep 1; printf '2\\n'; } | { read -r a; read -r -t 0.3 b; echo "rc=$? b=[$b]"; read -r c; echo "c=$c"; }`, "rc=142 b=[]\nc=2\n"],
  ["延迟交还：read -t 0 不把已用的行当成新输入", `{ printf '1\\n'; sleep 1; printf '2\\n'; } | { read -r a; read -t 0 && echo avail || echo none; read -r c; echo "c=$c"; }`, "none\nc=2\n"],
  // 0.1.4（0.1.2 实机报告）：sh / bash 指向 flash-sh 自己、/dev/zero 与 /dev/urandom、timeout 跑内建、read -p 非终端不打提示、
  // time 保留字、mapfile -n 只取 N 行、read -N 不拆分、cmp / nproc
  ["sh -c / bash -c / sh 脚本", `sh -c 'echo via-sh'; bash -c 'echo "via-bash $1"' x y; printf 'echo "script $1"\\n' > s.sh; sh s.sh arg; echo pipe | sh -c 'read v; echo "got $v"'`, "via-sh\nvia-bash y\nscript arg\ngot pipe\n"],
  ["/dev/zero 与 /dev/urandom", `head -c 16 /dev/zero | wc -c | tr -d ' '; head -c 16 /dev/urandom | wc -c | tr -d ' '; tr -dc a-z < /dev/urandom | head -c 8 | wc -c | tr -d ' '; head -c 100000 /dev/zero > z.bin; wc -c < z.bin | tr -d ' '; od -An -tx1 -N3 /dev/zero | tr -d ' '`, "16\n16\n8\n100000\n000000\n"],
  ["timeout 跑内建命令", `timeout 5 echo ok; timeout 5 printf '%s\\n' p; timeout 5 false; echo "rc=$?"`, "ok\np\nrc=1\n"],
  ["read -p：输入不是终端时不打提示", `echo x | { read -r -p 'prompt> ' v; echo "v=$v"; } 2>&1`, "v=x\n"],
  ["time 保留字（输出到 stderr，3 行）", `{ time -p true; } 2>&1 | cut -d' ' -f1 | tr '\\n' ,; echo; { time true; } 2>&1 | wc -l | tr -d ' '`, "real,user,sys,\n4\n"],
  ["mapfile -n 只取 N 行、read -N 不拆分", `seq 1 9 | { mapfile -t -n 2 a; read -r b; echo "\${a[*]} $b"; }; printf 'a b\\n' | { read -N 4 -r v w; echo "[$v][$w]"; }`, "1 2 3\n[a b\n][]\n"],
  ["cmp / nproc", `printf 'ab\\n' > a; printf 'xb\\n' > c; cmp a a && echo same; cmp a c | sed 's/char/byte/'; echo "rc=\${PIPESTATUS[0]}"; n=$(nproc); [ "$n" -ge 1 ] && echo nproc-ok`, "same\na c differ: byte 1, line 1\nrc=1\nnproc-ok\n"],
  ["read -t 超时精度（0.3 s，管道无数据）", `s=$(date +%s%N); sleep 2 | { read -r -t 0.3 x; echo "rc=$?"; e=$(date +%s%N); d=$(( (e - s) / 1000000 )); (( d >= 250 && d < 1500 )) && echo ok || echo "elapsed=$d"; }`, "rc=142\nok\n"],
];

// 脚本文件方式要把临时文件路径交给被测程序：Windows exe 在非 Windows 宿主上（WSL interop、跨平台 CI）
// 读不到 os.tmpdir() 给的 Linux 路径，会整排假红（下游第三轮报告 §6.3）。只有被测程序与宿主同平台时才跑这种方式。
function isWindowsExe(p) {
  try {
    const fd = fs.openSync(p, "r");
    const b = Buffer.alloc(2);
    fs.readSync(fd, b, 0, 2, 0);
    fs.closeSync(fd);
    return b.toString("latin1") === "MZ";
  } catch {
    return /\.exe$/i.test(p);
  }
}
const fileModeOk = isWindowsExe(bin) === (process.platform === "win32");
if (!fileModeOk) console.log("（被测程序与宿主平台不同：只跑 -c 方式，脚本文件方式跳过）");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "flash-sh-read-"));
let failed = 0;
let passed = 0;
let skipped = 0;
console.log("read 回归（" + bin + "）");

// 0.1.2 实机报告 P4：先确认被测 exe 能写临时目录和工作目录。exe 放在带「低完整性标签」（Low Mandatory Level）的目录里时，
// 从那里启动的程序继承 Low 完整性，写 %TEMP% / C: 一律被拒（os error 5，mktemp 报「拒绝访问」）——这是 Windows 的强制完整性
// 控制，不是 flash-sh 的缺陷。这时用到临时目录 / 写文件的用例跳过并说明原因，不报成失败。
const probe = (args) => spawnSync(bin, args, { encoding: "utf8", timeout: 30000, cwd: tmp });
const runs = probe(["-c", "echo ok"]);
const pt = probe(["-c", 'd=$(mktemp -d) && echo ok > "$d/p" && cat "$d/p" && rm -rf "$d"']);
const pw = probe(["-c", "echo ok > ./.flash-sh-probe && cat ./.flash-sh-probe && rm -f ./.flash-sh-probe"]);
const canRun = runs.status === 0 && (runs.stdout ?? "").trim() === "ok";
const tmpOk = !canRun || pt.status === 0 && (pt.stdout ?? "").trim() === "ok";
const cwdOk = !canRun || pw.status === 0 && (pw.stdout ?? "").trim() === "ok";
if (!tmpOk || !cwdOk) {
  console.log("");
  console.log("  ⚠ 被测 exe 写不了" + (!tmpOk ? "临时目录（mktemp）" : "") + (!tmpOk && !cwdOk ? "和" : "") + (!cwdOk ? "工作目录" : "") + "：" + JSON.stringify(((!tmpOk ? pt : pw).stderr || "").trim().slice(0, 200)));
  console.log("    常见原因：exe 放在带低完整性标签（icacls 显示 Mandatory Label\\Low Mandatory Level）的目录里，或被杀毒软件拦截。");
  console.log("    请把 flash-sh.exe 复制到普通目录（例如 %USERPROFILE%\\flash-sh-test）后再跑；下面用到临时目录 / 写文件的用例先跳过。");
  console.log("");
}
const needsWrite = (script) => /mktemp|(^|[^0-9&>])>{1,2}\s*(?!&|\/dev\/null)/.test(script);

for (const [label, script, want] of CASES) {
  if ((!tmpOk || !cwdOk) && needsWrite(script)) {
    skipped += 1;
    console.log("  - " + label + "：跳过（被测 exe 写不了临时目录 / 工作目录，见上）");
    continue;
  }
  const file = path.join(tmp, "case.sh");
  fs.writeFileSync(file, script + "\n");
  const modes = fileModeOk ? [["file", [file]], ["-c", ["-c", script]]] : [["-c", ["-c", script]]];
  for (const [mode, args] of modes) {
    const r = spawnSync(bin, args, { encoding: "utf8", timeout: 30000, cwd: tmp });
    const out = (r.stdout ?? "").replace(/\r\n/g, "\n");
    const good = r.status === 0 && out === want;
    if (good) {
      passed += 1;
      console.log("  ✓ " + label + "（" + mode + "）");
    } else {
      failed += 1;
      console.log("  ✖ " + label + "（" + mode + "）rc=" + r.status + (r.error ? " " + r.error.message : ""));
      console.log("      期望 " + JSON.stringify(want));
      console.log("      实际 " + JSON.stringify(out) + (r.stderr ? "  stderr " + JSON.stringify(r.stderr.slice(0, 300)) : ""));
    }
  }
}
fs.rmSync(tmp, { recursive: true, force: true });
console.log("read 回归：" + passed + "/" + (passed + failed) + " 通过" + (skipped ? "，" + skipped + " 条因环境不可写跳过（不是 flash-sh 的问题，见上方提示）" : ""));
process.exit(failed ? 1 : 0);
