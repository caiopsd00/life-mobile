# Life Mobile

App Android de agenda, cronograma e despertador. Os compromissos e alertas ficam em um SQLite por instalação. O app conversa diretamente com o Google e com o ChatGPT quando a pessoa autoriza a integração.

## O que já funciona na base local

- **Agenda:** em **Configurações**, escolha o período exibido e o intervalo vertical da grade (30 min, 1 h, 2 h, 3 h, 4 h ou 6 h). Na grade, deslize para navegar continuamente entre os dias. O gesto termina ao soltar o dedo, e o Life prepara os compromissos próximos usando a cópia local. O calendário no cabeçalho mostra a contagem por dia e permite saltar para uma data. A linha marca o horário atual na coluna de hoje. Compromissos sobrepostos aproveitam o espaço livre; quando a coluna fica estreita, toque em **+** seguido do número para abrir o grupo completo.
- **Cronograma:** linha do tempo horizontal com filtros de escala (horas, dias ou mês) e status. Mostra compromissos presenciais com **Mostrar no cronograma** ativado. Por padrão, inclui pendentes e em andamento e abre no mais antigo em aberto ou em hoje quando só há eventos futuros. **Hoje** posiciona a linha amarela na borda esquerda. Atualize o status no editor. Em séries, o status pode ser alterado por ocorrência.
- **Despertadores:** crie um alarme avulso pela aba **Despertadores**, com nome, horário e dias da semana. Um compromisso também pode ter vários despertadores com texto, pausa e configurações próprios. Os novos despertadores de compromisso tocam 30 minutos antes por padrão. O aviso padrão chega 2 horas antes do toque e pode ser ajustado ou desativado em **Controles avançados**, junto com som, vibração, soneca e tempo de toque. O padrão é tocar por 5 minutos e entrar em soneca ao fim desse tempo. Quando vários despertam juntos, o Android apresenta um por vez, em ordem de disparo.
- **Agendas:** crie, importe ou conecte suas agendas. Cada agenda tem cor e comportamento padrão (só visível, notificar ou despertar), que pode ser substituído no compromisso. Em **Configurações** da Agenda, do Cronograma ou dos Despertadores, selecione as agendas exibidas. As agendas são compartilhadas entre as três telas. A Agenda e o Cronograma também permitem incluir Despertador e Presencial. Em Despertadores, é possível filtrar os avulsos separadamente. Esses filtros de exibição preservam os disparos.
- **Revisão:** em **Menu → Revisar eventos**, revise os eventos em andamento e os próximos das agendas selecionadas. Cada série aparece uma vez, na posição da ocorrência elegível mais próxima. Use **Anterior**, **Pular** ou **Salvar e avançar** e acompanhe o total percorrido no topo.
- **Meu perfil:** uma conta local, identificada por e-mail, com senha e acesso opcional pela digital cadastrada no Android. A senha não é armazenada em texto puro; o verificador usa PBKDF2 com salt e fica no SecureStore. A biometria usa um item separado que exige autenticação do dispositivo. No APK, use **Meu perfil → Usar foto do Google**, escolha a conta e autorize o acesso ao perfil. A foto também aparece no botão do cabeçalho e fica salva no aparelho para funcionar offline.

Os compromissos incluem dias inteiros, fuso, recorrência, notificações e detalhes. No editor, escolha a agenda na lista, configure **Despertar** e **Notificar** separadamente e escolha a modalidade (presencial ou online). O Life pode ler agendas Google conectadas e enviar novos eventos quando você habilita essa permissão. O formulário usa o fuso local nos novos compromissos e preserva o fuso recebido ao importar ou sincronizar. Instagram, WhatsApp e Airbnb não foram integrados.

Ao atualizar uma instalação antiga, os registros das agendas padrão removidas ficam em **Sem agenda** e mantêm os alertas e a cor. É possível escolher uma agenda cadastrada editando o compromisso. Agendas personalizadas ou importadas são preservadas.

O SQLite não é um cofre criptografado por senha: ele usa o isolamento do Android. Esta versão não tem backup nem recuperação por e-mail; limpar os dados ou desinstalar apaga a base.

## Importar agendas do Google

Em **Agendas → Importar**, selecione arquivos `.ics` ou os ZIPs exportados pelo Google Agenda. Confira as agendas e toque em **Confirmar importação**. O Life guarda os eventos no aparelho como só visíveis. A importação não sobrescreve registros existentes. Para reconhecer uma agenda em outra exportação, mantenha o nome original do `.ics` dentro do ZIP.

O Life mantém eventos de dia inteiro, fusos, séries e exceções individuais. Ao salvar ou excluir um compromisso recorrente local ou importado, escolha **Este evento**, **Este e os eventos seguintes** ou **Todos os eventos**. O Life aplica a mudança à agenda e aos alertas no aparelho.

## Sincronizar com Google Agenda

Em **Agendas → Google Agenda**, conecte cada conta Google e autorize a leitura. O Life abre com a última cópia local, incluindo o histórico e os eventos futuros. A atualização online acontece em segundo plano ao desbloquear, voltar ao app e periodicamente enquanto ele está aberto. As mudanças disponíveis aparecem depois de gravadas no aparelho. Use **Sincronizar agora** para atualizar manualmente. Alterações de título, horário ou recorrência dos eventos sincronizados são feitas no Google Agenda. A agenda copia os lembretes de tela do evento ou os padrões da agenda, com até 28 dias de antecedência. Avisos por e-mail ficam identificados nos detalhes e são enviados pelo Google. Ajustes em **Notificar** ficam no Life. Use **Usar lembretes do Google** para retomar os avisos sincronizados. Se o Google Agenda também estiver configurado para notificar no aparelho, os dois apps podem avisar. Ao desconectar, a última cópia fica no aparelho.

Em **Detalhes → Mais opções**, eventos sincronizados mostram os nomes e e-mails disponíveis, o organizador, as respostas dos convidados, a conferência, os links dos anexos e o atalho para o evento no Google Agenda. A cor do evento vem da paleta do Google e pode ser ajustada no Life. Os links de anexos respeitam as permissões do Google.

Para enviar eventos, toque em **Permitir criar eventos** na conta Google. Ao criar um evento, escolha uma agenda Google que permita escrita e toque em **Salvar e enviar ao Google**. O evento fica no aparelho e o Life tenta enviá-lo ao sincronizar, inclusive depois de voltar a ficar online. Use **Salvar só no Life** para um evento local. Os envios incluem título, horário, local, descrição e recorrência. Se houver participantes, revise os e-mails e a conta de envio e toque em **Enviar convites**. O Google inclui os convidados no evento e envia os convites. Cada convidado controla quando o evento aparece na própria agenda. Em modo avião, o envio aguarda conexão com a conta confirmada. **Salvar no Google sem convites** mantém os participantes desse cadastro no Life. Alterações futuras de convidados do evento sincronizado são feitas no Google Agenda.

Em **Agendas → Google Agenda**, use **Autorizar Contatos do Google** para pesquisar pelo nome ou pelo e-mail no editor de um evento. Para uma conta de trabalho configurada, **Autorizar diretório da organização** habilita a busca corporativa quando a organização permite. A busca usa nomes, e-mails e fotos da conta da agenda. Quando a foto não estiver disponível, o Life mostra as iniciais. O autocomplete também sugere participantes já salvos na agenda selecionada. Ao escolher um resultado, a foto e o nome disponíveis ficam junto do participante. No APK, você pode autorizar a busca dos Contatos pelo próprio campo **Adicionar participante**. Digitar um e-mail manualmente funciona sem a busca online.

Em **Detalhes** de um novo evento, ative **Gerar link do Google Meet** e toque em **Salvar e enviar ao Google**. Em um evento já sincronizado, o mesmo controle solicita o link naquele evento, ou na série quando a edição é da série. A agenda precisa permitir escrita e Google Meet. O link aparece após o Google concluir a solicitação e o Life sincronizar. Em **Abrir Google Meet**, toque para entrar na sala. Adicionar um Meet a um evento existente mantém os participantes cadastrados no Google Agenda.

Ao criar um compromisso **Fora do escritório**, o Life seleciona a agenda principal identificada da conta de trabalho configurada e marca **Recusar apenas novos convites em conflito**. O botão de envio aparece quando a própria conta de trabalho está autorizada a criar eventos. O Google começa a aplicar a regra após receber o bloqueio, preservando as reuniões já marcadas. A opção **Dia inteiro** é enviada como um bloqueio com horários, da meia-noite do primeiro dia à meia-noite depois do último dia.

A conexão usa Google Play services, com o escopo `https://www.googleapis.com/auth/calendar.readonly` para leitura e com a autorização separada `https://www.googleapis.com/auth/calendar.events` para criar eventos. Para a busca de participantes, são usadas autorizações opcionais de leitura `https://www.googleapis.com/auth/contacts.readonly` e `https://www.googleapis.com/auth/directory.readonly`. A foto do próprio perfil usa a permissão opcional `https://www.googleapis.com/auth/userinfo.profile`. No Google Cloud, use um projeto próprio do Life, ative a Google Calendar API e a People API, configure o consentimento e cadastre um cliente OAuth **Android** com o pacote Android efetivo desse build e o SHA-1 do certificado que assina o build usado. Em modo de teste, inclua cada conta entre os usuários de teste. Builds debug e EAS podem ter certificados diferentes. O módulo usa a identificação do pacote e da assinatura, sem segredo OAuth no app.

Teste em um build Android próprio do Life, pois o Expo Go não inclui o módulo `life-google-calendar`. Conecte uma conta com agendas de teste, confira um evento já importado por ZIP e confirme que ele aparece uma vez. Edite e exclua eventos no Google Agenda, sincronize e confira as mudanças na Agenda e no Cronograma. Depois teste outra conta e abra o Life em modo avião para conferir a cópia local. Ative a criação, cadastre um evento em modo avião e sincronize após reconectar. Confira que aparece uma vez no Life e uma vez no Google Agenda. Em um evento de teste, configure avisos de 1, 2 e 3 dias antes no Google e confirme que aparecem no Life. Autorize os Contatos e, se disponível, o diretório da organização. Busque um contato de teste com foto, confirme o convite para uma conta de teste, confira a resposta no Google e sincronize para atualizar a lista no Life.

## Assistente de eventos (ChatGPT)

Na Agenda, toque no ícone de brilho; também dá para acessar por **Meu perfil → ChatGPT**. Toque em **Entrar com ChatGPT**, autorize no navegador e volte ao Life. É necessário um plano elegível ao uso no app e um APK com o módulo nativo (não funciona no Expo Go). A conexão usa o fluxo oficial [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source); não há chave de API, servidor do Life ou fallback pago.

Escolha a agenda e tente “Amanhã às 9h, dentista por 45 minutos”. O LangChain Core valida a única ferramenta, `life.create_event`. O Life mostra a proposta, e somente **Confirmar e salvar** grava um novo evento. O evento é só visível: sem alarmes, convites ou notificações. O assistente não lê, edita ou exclui registros da agenda. Só o pedido, o fuso e a data atual são enviados à OpenAI; as credenciais ficam protegidas no aparelho.

Para testar, descarte a primeira proposta e confirme que nada apareceu na agenda. Repita e confirme. Para ver esse mesmo evento no cronograma, edite o compromisso presencial e ative **Mostrar no cronograma**. Em seguida, tente pedir para apagar um evento: o assistente não tem essa ferramenta.

## Rodar e gerar o APK

Na raiz deste repo, com Node compatível:

```sh
npm ci
npm run typecheck
npm test
npx expo export --platform android
```

### Configuração local

Copie `.env.example` para `.env` se precisar definir o pacote Android ou preservar a automação de uma conta de trabalho. `LIFE_ANDROID_PACKAGE` permite gerar uma atualização com o mesmo identificador Android de uma instalação anterior. O padrão do projeto é `app.lifemobile.android`. Confirme o identificador e a assinatura antes de distribuir o primeiro build. O Expo Go pode abrir um armazenamento separado ao identificar o novo slug como outro projeto. Se precisar abrir a instalação de desenvolvimento anterior, use temporariamente `LIFE_EXPO_SLUG` com o slug anterior no `.env` local.

`EXPO_PUBLIC_LIFE_WORKSPACE_DOMAIN` e `EXPO_PUBLIC_LIFE_WORKSPACE_LABEL` configuram a seleção da agenda de trabalho e o acesso ao diretório corporativo. Sem domínio configurado, essa automação fica desativada. Variáveis usadas em um build podem aparecer no app distribuído. Use apenas configurações públicas. Tokens e senhas ficam nos armazenamentos seguros do dispositivo. Configure chaves de assinatura no EAS e mantenha arquivos de credenciais, bases, exportações de agendas e o `.env` fora do Git. Se um build privado no EAS precisar dessas opções, configure as variáveis no ambiente usado pelo perfil de build. Use `EXPO_NO_DOTENV=1 npx expo config` para verificar os padrões do checkout público sem carregar o arquivo local.

### Gerar o APK no projeto EAS do Life

Confirme que você está na raiz do repositório do Life com `git rev-parse --show-toplevel`. O projeto EAS usa o slug `life-mobile`. O nome exibido é **Life**.

Se o repositório ainda estiver sem commits, registre os arquivos do projeto antes do primeiro build:

```sh
git add .gitignore .env.example README.md app.json app.config.ts eas.json index.ts modules package.json package-lock.json src tests tsconfig.json
git commit -m "Preparar primeiro APK do Life"
```

Entre no Expo e crie um projeto EAS separado para este repositório:

```sh
npx eas-cli@latest login
npx eas-cli@latest init
npx eas-cli@latest project:info
```

No `init`, selecione o projeto novo `life-mobile` na sua conta. Confira o projeto e o proprietário antes de continuar. Gere o APK com o perfil `preview`, que já está configurado para distribuição interna:

```sh
npx eas-cli@latest build --platform android --profile preview
```

No primeiro APK do Life, gere um keystore próprio quando o EAS pedir e mantenha a mesma assinatura nas próximas atualizações. Abra o link do build no Samsung, baixe o APK e instale. O APK tem uma base separada do Expo Go. Para levar os eventos ao APK, use sua exportação original ou conecte as agendas Google.

Para a integração com o Google, obtenha o SHA-1 da chave Android em **Credentials** no projeto EAS do Life ou em `npx eas-cli@latest credentials -p android`. No projeto Google Cloud do Life, habilite **Google Calendar API** e **People API** e cadastre um cliente OAuth **Android** com o pacote Android efetivo do build e esse SHA-1. Em modo de teste, adicione as contas Google na lista de usuários de teste. Para build local com JDK e SDK Android configurados, use `npm run android`.

## Teste no Samsung

1. Crie sua conta. Em **Meu perfil → Vincular minha digital**, confirme sua senha e use o leitor na solicitação do Android. Bloqueie o app e teste o login com digital e com senha. Feche e reabra para conferir a persistência.
2. Em **Agendas**, crie três agendas, uma para cada comportamento. Crie compromissos com horários futuros e ative **Mostrar no cronograma** em um compromisso presencial. Confira o registro nas duas visões. Alterne para dia inteiro, edite e apague um dos compromissos.
3. Em **Despertadores**, permita notificações e alarmes exatos. Permitir tela cheia também é recomendado para testar com a tela bloqueada. Se você mudou uma permissão e a tela não atualizou, toque em **Verificar permissões**.
4. Programe três despertadores no mesmo horário, com nomes e tempos de toque diferentes. Ative o modo avião e bloqueie a tela. Na tela cheia, toque em **Soneca** no primeiro e **Desativar** no segundo. Deixe o terceiro tocar até entrar sozinho em soneca. Confira se cada soneca voltou no horário configurado. Repita com a tela desbloqueada para verificar a notificação expandida e seus dois botões.
5. Repita com um alarme avulso já programado, reinicie o aparelho e aguarde o toque **antes do primeiro desbloqueio**. Após desbloquear, confira o título e o toque personalizado em um novo disparo. Para testar recuperação da fila, interrompa o processo durante o primeiro de três alarmes e confira a ordem e a soneca ao retomá-lo.
6. Cadastre uma série anual que começou no passado e cuja próxima ocorrência esteja a mais de seis meses. Confira o próximo disparo na lista. Valide também a renovação com o Life fechado e em modo avião.

O Life usa `AlarmManager.setAlarmClock` para o toque e recalcula uma reserva de disparos em segundo plano com os dados locais. A renovação depende de quando o Android executa o trabalho agendado. Alarmes em espera, em toque e em soneca ficam salvos para recuperação após interrupção. Após uma reinicialização, os horários já programados podem ser rearmados antes do primeiro desbloqueio. Nesse período o alarme usa um título genérico e, se houver toque personalizado, usa o padrão do sistema. O Android não dispara com o aparelho desligado. **Forçar parada** pode cancelar o agendamento até reabrir o Life.
