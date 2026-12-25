# Life Mobile

## Entrega de APKs

A entrega é pela conversa: envie no chat o APK assinado do Life, como arquivo, e o usuário baixa no celular. Não use o Drive.

Para pedidos de build na nuvem pelo EAS, use `--no-wait` e encerre após informar o envio e o link que aparecer na resposta inicial, sem monitorar o build. Quando houver um APK disponível, entregue o arquivo pela conversa.

Para iniciar um build local em segundo plano, use `~/.config/life-mobile/start-apk-local.zsh`. O log completo fica em `~/Downloads/Life-builds/`, ao lado do APK, e a última linha (`[LIFE_FIM]`) diz se deu certo. Não envie o log no chat; se o usuário perguntar o andamento, responda em poucas linhas a partir dele. O padrão local é `preview-samsung` com ARM64 e a assinatura do Life. Use `--profile preview` para o APK universal. Só use `--profile development-samsung` quando o pedido for pelo Life Dev. Os APKs de desenvolvimento têm prefixo `Life-Dev-`.

## Fluxo de branches

`dev` é o rascunho, sincronizado entre os aparelhos. `main` é a versão oficial e só recebe um commit por rodada, por pull request com squash merge.

1. Antes de editar, traga a `dev` mais recente do GitHub. Só um aparelho edita por vez.
2. A cada ajuste pronto, com o typecheck e os testes do fluxo mexido passando, faça commit (`tipo: mensagem`) e push na `dev`, sem perguntar.
3. No "review e deploy", envie as correções também para a `dev`, entregue o APK e espere.
4. Abra o pull request e faça o merge na `main` somente depois que o usuário testar o APK e responder "pode subir" no chat. A aprovação vale só para aquela rodada. Se a `dev` mudar depois dela, peça de novo.
5. Depois do merge, recrie a `dev` a partir da `main`. Nos outros aparelhos, confira se não há trabalho sem enviar antes de alinhar a cópia local.

Não contorne nem altere a proteção da `main`. O repositório é público: antes de cada push, confira se as mudanças não trazem chaves nem dados reais de pessoas. Nos testes, use somente dados fictícios.

## Life no servidor

`server/` é o servidor do Life: roda em Node, só no próprio computador, publicado pela rede privada (serviço `life-servidor`, log em `journalctl --user -u life-servidor`). Endereços e aparelhos liberados ficam em `~/.config/life-servidor/config.json`; as cópias de segurança, em `~/.local/share/life-servidor/copias`. Nada disso vai para o Git.

- A ida para o servidor tem quatro fases, e quem descreve cada uma é o servidor (`server/phases.ts`); a tela do celular só mostra e obedece. A próxima fase só libera com `node server/liberar.ts <fase>`, depois de conferir os dados da anterior.
- Só um lado escreve no Google Agenda. Até a fase 4, é o celular: antes disso, o servidor não envia nada às agendas do usuário.
- A fase 3 treina a escrita numa agenda criada só para isso, “Life · Teste” (`server/testar.ts`, com as situações em `server/testCases.ts`), e com uma autorização do Google que não alcança as agendas do usuário. O resultado fica em `~/.local/share/life-servidor/teste/ultimo.json`; o que foi pedido ao Google, em `pedidos.txt`.
- Uma cópia de segurança guardada nunca é alterada nem apagada; o servidor trabalha sobre outra cópia do banco.
- Restaurar uma cópia é com o celular (`src/lifeServer/restore.ts`): ele guarda uma cópia de como está, troca o banco inteiro e nunca envia ao Google o que a cópia antiga ainda esperava enviar.
- `server/loader.ts` deixa o servidor usar o próprio código do Life, com substitutos do celular em `server/phone/`. Por isso, em `src/`, não use sintaxe do TypeScript que gera código (`enum`, `readonly` no construtor).
