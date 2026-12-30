#!/bin/bash
# Compila o módulo de despertadores (menos a ponte com o app) com o Kotlin do Gradle já baixado e roda AlarmTurnsSmoke.kt;
# depois repete nele histórias sorteadas da imitação que os outros testes usam (tests/support/fakeAndroid.ts).
# Precisa de um build Android anterior neste computador e do SDK em ANDROID_HOME (ou ~/Android/sdk).
set -eo pipefail
G=$HOME/.gradle; L=$(ls -d $G/wrapper/dists/gradle-*-bin/*/gradle-*/lib | tail -1); M=$G/caches/modules-2/files-2.1
JSON=$(find $M/org.json -name 'json-*.jar' | grep -v sources | head -1); ANN=$(find $M/org.jetbrains/annotations -name 'annotations-13*.jar' | head -1)
CP=$(ls $L/kotlin-compiler-embeddable-*.jar $L/kotlin-stdlib-*.jar $L/kotlin-script-runtime-*.jar $L/kotlin-reflect-*.jar $L/kotlin-daemon-embeddable-*.jar $L/kotlinx-coroutines-core-jvm-*.jar | tr '\n' ':')$ANN
T=$(find $M/org.jetbrains.intellij.deps -name 'trove4j*.jar' | head -1); STD=$(ls $L/kotlin-stdlib-*.jar | head -1); OUT=$(mktemp -d); trap 'rm -rf "$OUT"' EXIT
R=$(cd "$(dirname "$0")/../.." && pwd); K=$R/modules/life-alarms/android/src/main/java/expo/modules/lifealarm
echo "package expo.modules.lifealarm; object R { object raw { const val domo_aprovar=1; const val domo_pagamento=2 }; object drawable { const val life_notification=3 } }; object AlarmRenewal { fun update(c: android.content.Context, n: Boolean, at: Long, urgent: Boolean = false) {}; fun now(c: android.content.Context) {} }" > $OUT/R.kt
AND=$(ls -d ${ANDROID_HOME:-$HOME/Android/sdk}/platforms/android-* | tail -1)/android.jar
java -cp "$CP:$T" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -no-stdlib -no-reflect -nowarn -d $OUT -cp "$JSON:$STD:$AND" $(ls $K/*.kt | grep -vE 'LifeAlarmsModule|AlarmRenewalService') $OUT/R.kt $R/tests/native/*.kt &
COMPILER=$!; (cd $R && TRACE=$OUT/trace.jsonl npx vitest run tests/native/fakeAndroid.test.ts 2>&1 | grep -E 'Tests|Error'); wait $COMPILER
java -cp "$OUT:$JSON:$STD" expo.modules.lifealarm.AlarmTurnsSmokeKt
java -cp "$OUT:$JSON:$STD" expo.modules.lifealarm.ReplayKt $OUT/trace.jsonl
