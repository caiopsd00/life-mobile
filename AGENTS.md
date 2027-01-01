# Life Mobile

## Entrega de APKs

A entrega é pela conversa: envie no chat o APK assinado do Life, como arquivo, e o usuário baixa no celular. Não use o Drive.

Para pedidos de build na nuvem pelo EAS, use `--no-wait` e encerre após informar o envio e o link que aparecer na resposta inicial, sem monitorar o build. Quando houver um APK disponível, entregue o arquivo pela conversa.

Para iniciar um build local em segundo plano, use `~/.config/life-mobile/start-apk-local.zsh`. O log completo fica em `~/Downloads/Life-builds/`, ao lado do APK, e a última linha (`[LIFE_FIM]`) diz se deu certo. Não envie o log no chat; se o usuário perguntar o andamento, responda em poucas linhas a partir dele. O padrão local é `preview-samsung` com ARM64 e a assinatura do Life. Use `--profile preview` para o APK universal. Só use `--profile development-samsung` quando o pedido for pelo Life Dev. Os APKs de desenvolvimento têm prefixo `Life-Dev-`.

## Fluxo de branches

`dev` é o rascunho, sincronizado entre os aparelhos. `main` é a versão oficial e só recebe um commit por rodada, por pull request com squash merge.

1. Antes de editar, traga a `dev` mais recente do GitHub. Só um aparelho edita por vez.
2. A cada ajuste pronto, com o typecheck e os testes do fluxo mexido passando, faça commit (`tipo: mensagem`) e push na `dev`, sem perguntar.
3. No "review e deploy", envie as correções também para a `dev`, entregue o APK e espere. Se a rodada mexeu em `modules/life-alarms`, `core/alarms` ou `tests/support/fakeAndroid.ts`, rode antes `tests/native/run.sh`: as regras do despertador estão no Kotlin e repetidas no app. Regra nova entra também nas histórias sorteadas dele (`tests/native/fakeAndroid.test.ts` e `Replay.kt`).
4. Abra o pull request e faça o merge na `main` somente depois que o usuário testar o APK e responder "pode subir" no chat. A aprovação vale só para aquela rodada. Se a `dev` mudar depois dela, peça de novo.
5. Depois do merge, recrie a `dev` a partir da `main`. Nos outros aparelhos, confira se não há trabalho sem enviar antes de alinhar a cópia local.

`docs/` são as páginas públicas do Life (apresentação e política de privacidade), exigidas pelo Google e publicadas pelo GitHub Pages. O texto só muda com a aprovação do usuário. Elas saem da `main`, porque o GitHub apaga a `dev` a cada merge: depois de cada um, confira se continuam no ar.

Não contorne nem altere a proteção da `main`. O repositório é público: antes de cada push, confira se as mudanças não trazem chaves nem dados reais de pessoas. Nos testes, use somente dados fictícios.

## Life no servidor

`server/` é o servidor do Life: roda em Node, só no próprio computador, publicado pela rede privada (serviço `life-servidor`, log em `journalctl --user -u life-servidor`). Ele nunca roda da pasta do repositório: com tudo em commit, `node server/publicar.ts` põe aquela versão em `~/.local/opt/life-servidor/versoes`, testa com dados fictícios (também a edição pelo computador, mesmo antes de liberada) e só então a coloca em uso; se ela não responder, a anterior volta sozinha. `--so-conferir` para no teste. Endereços e aparelhos liberados ficam em `~/.config/life-servidor/config.json`; as cópias de segurança, em `~/.local/share/life-servidor/copias`. Nada disso vai para o Git.

- A ida para o servidor vai em fases, e quem descreve cada uma é o servidor (`server/phases.ts`); a tela do celular só mostra e obedece. A próxima fase só libera com `node ~/.local/opt/life-servidor/atual/server/liberar.ts <fase>`, depois de conferir os dados da anterior. A 5, editar pelo computador, só aparece depois de liberada, e liberar pede um novo ok do usuário. Cada entrada do servidor e a fase a partir da qual ela responde ficam em `server/entries.ts`; o que não está ali não existe.
- Só um lado escreve em cada agenda do Google. Desde 30/12/2026, na fase 5, é o servidor em todas: cada agenda do Google, e o resto do Life de uma vez, passa a ter um dono, o celular ou o servidor (`core/storage/sides.ts`): só o dono grava e fala com o Google por ela, e o outro lado manda pedidos (`core/storage/exchange*.ts`, `src/lifeServer/exchange.ts`). Antes de liberada, tudo é do celular e nada disso roda. As agendas passam uma por vez, a menos importante primeiro, com uma cópia antes.
- Na fase 5, um processo só grava no banco do servidor e atende o celular e a página (`server/life/`). O que é dele fica em `~/.local/share/life-servidor/central`: `estado.json`, uma cópia do banco por dia em `copias/`, que nunca é alterada, e, em `google-<mês>.log`, cada mudança pedida ao Google, sem o conteúdo. Mudanças demais de uma vez param tudo o que iria ao Google (`server/life/brake.ts`), até o usuário liberar em “Life no servidor”. A página só fala com o servidor do Life: o que ela pede ao painel do Air Domo passa por `server/panel.ts`, com a lista do que pode.
- O celular pergunta ao painel do Air Domo a cada 5 minutos o que espera o usuário (`AirDomoWatch.kt`). Quando o painel diz que há conversa com hóspede (`talking`), o celular fica na linha com ele (`AirDomoLine.kt`, com o aviso fixo “Conversando com hóspede”) e o caso novo toca na hora, até a conversa acabar. Não usa permissão nova.
- O próximo aviso das contas, que o painel diz em `/api/personal/alarm`, vira um despertador comum do Life (`server/life/billsAlarm.ts`), sem depender de APK. O que o usuário fizer com ele vale: movido ou apagado, o servidor não mexe.
- Quando o usuário aprova no painel a mudança do despertador do hóspede, o servidor vê em `/api/arrival/alarm`, a cada 3 segundos, move só o toque daquele dia (`server/life/moveAlarm.ts`) com uma ordem ao celular e conta ao painel como foi. O despertador é achado pelo nome, sem contar emoji nem acento.
- Quem toca é sempre o celular. O que se faz com um despertador no computador vira uma ordem (`core/protocol/alarmOrders.ts`), que o celular cumpre antes de mandar o plano ao Android.
- Num celular novo, ou quando um dos dois volta a uma cópia antiga, nada vai nem vem até o usuário escolher, em “Life no servidor”, com qual Life continuar.
- `web/` é o Life no computador: as telas de `src/`, com substitutos do celular em `web/phone/`. Depois de mudar uma tela ou a página, publique o servidor, que leva a página junto. Uma tela que usa o que a página não tem impede a publicação; o que fica só no celular por escolha está escrito em `web/vite.config.ts`. O painel do Air Domo abre dentro dela, pelo menu.
- O servidor guarda em `espelho/` o mesmo banco do celular (`src/lifeServer/mirror.ts` e `server/mirror.ts`). Uma tabela nova que o servidor precise ter entra em `mirrorFormat.ts`, e o passo do banco que cria a tabela, ou uma coluna numa delas, chama `noteChanges` (`core/storage/sides.ts`); os dois casos também entram em `tests/support/olderLife.ts`, e `tests/storage.test.ts` falha se algo ficar de fora. Uma vez por dia os dois lados se comparam; uma diferença é consertada e anotada em `espelho/estado.json`, e o motivo precisa ser entendido. Toda conferência, igual ou não, deixa uma linha em `conferencias.log` (em `espelho/` até a fase 4, em `central/` na 5): dia sem linha não foi conferido.
- O servidor precisa conhecer a versão do banco do celular: atualize o servidor antes de instalar um APK com migração nova. E o contrário: o servidor novo tem de entender o APK que já está no celular. O que esse APK diz e lê está guardado em `tests/support/phoneInUse.ts`: campo novo é opcional, e nada troca de nome nem sai enquanto ele depender disso. A cada APK aprovado, atualize os exemplos.
- A fase 3 treina a escrita em duas agendas criadas só para isso, “Life · Teste” e “Life · Teste 2” (`server/testar.ts`, com as situações em `server/testCases.ts`), e com uma autorização do Google que não alcança as agendas do usuário. O resultado fica em `~/.local/share/life-servidor/teste/ultimo.json`; o que foi pedido ao Google, em `pedidos.txt`.
- Uma cópia de segurança guardada nunca é alterada nem apagada; o servidor trabalha sobre outra cópia do banco.
- Restaurar uma cópia é com o celular (`src/lifeServer/restore.ts`): ele guarda uma cópia de como está, troca o banco inteiro e nunca envia ao Google o que a cópia antiga ainda esperava enviar.
- O que o app, o servidor e a página dividem fica em `core/`, que não importa nada deles nem do Expo; o que as regras precisam de fora entra por `core/device.ts` (`src/phone/device.ts`, `server/device.ts` e `web/device.ts`). O Node roda `core/` direto, com `server/loader.ts`: por isso, ali não use sintaxe do TypeScript que gera código (`enum`, `readonly` no construtor).
