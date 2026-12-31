ulimit -c 0
# S is a scratch folder: these scripts go in $S/t, and a build of the passphrase version in $S/old
R="${MUSIKEY:?set to the project folder}"; S="${S:?set to a scratch folder}"; E="$R/node_modules/electron/dist/electron"
run(){ mkdir -p $S/ud-$2; A=$R H=h; [ $1 = up1 ] && A=$S/old H=h-old; APPDIR=$A SCEN=$1 UD=$S/ud-$2 REL=$3 env -u ELECTRON_RUN_AS_NODE timeout -k 2 75 "$E" $S/t/$H.js --mute-audio >$S/t/$1.log 2>&1; echo "$1 exit $?"; }
rm -f $S/t/*.log
for x; do rm -rf $S/ud-$x; mkdir -p $S/ud-$x; case $x in
 kernel) (run k1 kernel 7.1; run k2 kernel 7.2; run k3 kernel 7.1)&;; port) rm -rf $S/ud-portB $S/ud-portC; (run pA port; run pB portB; run pC portC)&;;
 tune) (run tune tune; run tune2 tune)&;; up) (run up1 up; run up2 up; run up3 up)&;; code) (run code code; run code2 code)&;;
 bad) printf 'xxxxx%.0s' $(seq 20) >$S/ud-bad/credentials.enc; run bad bad&;; svc) run svc svc & for i in $(seq 40); do curl -s -m1 127.0.0.1:9817/status >/dev/null && break; sleep .3; done;; *) run $x $x &;; esac; done; wait
grep -hE "PASS|FAIL|ERROR|console|failures: [1-9]" $S/t/*.log
