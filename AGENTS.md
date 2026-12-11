# Life Mobile

## Entrega de APKs

Quando o usuário pedir a entrega de um APK do Life já disponível, leia no Mac o destino em `~/.config/life-mobile/apk-drive-folder`. Envie somente o APK assinado do Life para essa pasta e verifique na pasta remota se o arquivo aparece. Coloque no chat o link individual do APK.

Use somente a pasta indicada. Preserve o controle de acesso da pasta e do arquivo. Mantenha o endereço privado fora do Git. Se o Drive exigir autenticação, peça ao usuário para entrar com a conta que recebeu acesso à pasta.

Para pedidos de build na nuvem pelo EAS, use `--no-wait` e encerre após informar o envio e o link que aparecer na resposta inicial. Entregue o arquivo pelo Drive quando houver um APK disponível, sem monitorar builds na nuvem.

Para iniciar um build local em segundo plano, use `~/.config/life-mobile/start-apk-local.zsh` e informe no chat os links do log completo e do resumo com percentual após o disparo. O script atualiza os dois arquivos durante o build. O padrão local é `preview-samsung` com ARM64 e a assinatura do Life. Use `--profile preview` para o APK universal. Só use `--profile development-samsung` quando o pedido for pelo Life Dev. Os APKs de desenvolvimento têm prefixo `Life-Dev-`.
