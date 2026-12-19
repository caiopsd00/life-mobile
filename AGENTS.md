# Life Mobile

## Entrega de APKs

Quando o usuário pedir a entrega de um APK do Life já disponível, leia no Mac o destino em `~/.config/life-mobile/apk-drive-folder`. Envie somente o APK assinado do Life para essa pasta e verifique na pasta remota se o arquivo aparece. Coloque no chat o link individual do APK.

Use somente a pasta indicada. Preserve o controle de acesso da pasta e do arquivo. Mantenha o endereço privado fora do Git. Se o Drive exigir autenticação, peça ao usuário para entrar com a conta que recebeu acesso à pasta.

Para pedidos de build na nuvem pelo EAS, use `--no-wait` e encerre após informar o envio e o link que aparecer na resposta inicial. Entregue o arquivo pelo Drive quando houver um APK disponível, sem monitorar builds na nuvem.

Para iniciar um build local em segundo plano, use `~/.config/life-mobile/start-apk-local.zsh`. O log completo fica em `~/Downloads/Life-builds/`, ao lado do APK, e a última linha (`[LIFE_FIM]`) diz se deu certo. Não envie o log no chat; se o usuário perguntar o andamento, responda em poucas linhas a partir dele. O padrão local é `preview-samsung` com ARM64 e a assinatura do Life. Use `--profile preview` para o APK universal. Só use `--profile development-samsung` quando o pedido for pelo Life Dev. Os APKs de desenvolvimento têm prefixo `Life-Dev-`.

## Fluxo de branches

`dev` é o rascunho, sincronizado entre os aparelhos. `main` é a versão oficial e só recebe um commit por rodada, por pull request com squash merge.

1. Antes de editar, traga a `dev` mais recente do GitHub. Só um aparelho edita por vez.
2. A cada ajuste pronto, com o typecheck e os testes do fluxo mexido passando, faça commit (`tipo: mensagem`) e push na `dev`, sem perguntar.
3. No "review e deploy", envie as correções também para a `dev`, entregue o APK e espere.
4. Abra o pull request e faça o merge na `main` somente depois que o usuário testar o APK e responder "pode subir" no chat. A aprovação vale só para aquela rodada. Se a `dev` mudar depois dela, peça de novo.
5. Depois do merge, recrie a `dev` a partir da `main`. Nos outros aparelhos, confira se não há trabalho sem enviar antes de alinhar a cópia local.

Não contorne nem altere a proteção da `main`. O repositório é público: antes de cada push, confira se as mudanças não trazem chaves nem dados reais de pessoas. Nos testes, use somente dados fictícios.
