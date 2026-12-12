# Life Mobile

App Android de agenda, cronograma e despertador. Os compromissos e alertas ficam em um SQLite por instalação. O app conversa diretamente com o Google e com o ChatGPT quando a pessoa autoriza a integração.

## O que já funciona na base local

- **Agenda:** em **Configurações**, escolha o período exibido e o intervalo vertical da grade (30 min, 1 h, 2 h, 3 h, 4 h ou 6 h). Na grade, deslize para navegar continuamente entre os dias. O gesto termina ao soltar o dedo, e o Life prepara os compromissos próximos usando a cópia local. O calendário no cabeçalho mostra a contagem por dia e permite saltar para uma data. A linha marca o horário atual na coluna de hoje. Compromissos sobrepostos aproveitam o espaço livre; quando a coluna fica estreita, toque em **+** seguido do número para abrir o grupo completo.
- **Cronograma:** linha do tempo horizontal com filtros de escala (horas, dias ou mês) e status. Mostra compromissos presenciais com **Mostrar no cronograma** ativado. Por padrão, inclui pendentes e em andamento e abre no mais antigo em aberto ou em hoje quando só há eventos futuros. **Hoje** posiciona a linha amarela na borda esquerda. Atualize o status no editor. Em séries, o status pode ser alterado por ocorrência.
- **Despertadores:** crie um alarme avulso pela aba **Despertadores**, com nome, horário e dias da semana. Um compromisso também pode ter vários despertadores com texto, pausa e configurações próprios. Os novos despertadores de compromisso tocam 30 minutos antes por padrão. O aviso padrão chega 2 horas antes do toque e pode ser ajustado ou desativado em **Controles avançados**, junto com som, vibração, soneca e tempo de toque. O padrão é tocar por 5 minutos e entrar em soneca ao fim desse tempo. Quando vários despertam juntos, o Android apresenta um por vez, em ordem de disparo.
- **Agendas:** crie, importe ou conecte suas agendas. Cada agenda tem cor. Em **Agendas**, segure ≡ e arraste para ordenar; a ordem vale para os filtros e para a escolha da agenda. Escolha a **Agenda preferencial**, onde todo compromisso novo começa. Compromissos novos só podem ir para agendas do Google com envio autorizado ou para agendas locais criadas no Life; feriados, agendas somente leitura e importações ficam de fora. Os alertas de cada compromisso novo seguem os padrões de **Notificar** e **Tocar como despertador** das configurações da Agenda. Em **Configurações** da Agenda, do Cronograma ou dos Despertadores, selecione as agendas exibidas. As agendas são compartilhadas entre as três telas. A Agenda e o Cronograma também permitem incluir Despertador e Presencial. Em Despertadores, é possível filtrar os avulsos separadamente. Esses filtros de exibição preservam os disparos.
- **Revisão:** em **Menu → Revisar eventos**, revise os eventos em andamento e os próximos das agendas selecionadas. Cada série aparece uma vez, na posição da ocorrência elegível mais próxima. Use **Anterior**, **Pular** ou **Salvar e avançar** e acompanhe o total percorrido no topo.
- **Meu perfil:** uma conta local, identificada por e-mail, com senha e acesso opcional pela digital cadastrada no Android. A senha não é armazenada em texto puro; o verificador usa PBKDF2 com salt e fica no SecureStore. A biometria usa um item separado que exige autenticação do dispositivo. No APK, use **Meu perfil → Usar foto do Google**, escolha a conta e autorize o acesso ao perfil. A foto também aparece no botão do cabeçalho e fica salva no aparelho para funcionar offline.

Os compromissos incluem dias inteiros, fuso, recorrência, notificações e detalhes. No editor, escolha a agenda na lista, configure **Despertar** e **Notificar** separadamente e escolha a modalidade (presencial ou online). O Life pode ler agendas Google conectadas e enviar novos eventos quando você habilita essa permissão. O formulário usa o fuso local nos novos compromissos e preserva o fuso recebido ao importar ou sincronizar. Instagram, WhatsApp e Airbnb não foram integrados.

Ao atualizar uma instalação antiga, os registros das agendas padrão removidas ficam em **Sem agenda** e mantêm os alertas e a cor. É possível escolher uma agenda cadastrada editando o compromisso. Agendas personalizadas ou importadas são preservadas.

O SQLite não é um cofre criptografado por senha: ele usa o isolamento do Android. Esta versão não tem backup nem recuperação por e-mail; limpar os dados ou desinstalar apaga a base.

## Consultas locais

Ao abrir o Life, o app lê as agendas e as configurações de exibição. A grade solicita ao SQLite os blocos de datas visíveis e prepara os blocos vizinhos enquanto a interface está ociosa. As visões mensal e de lista e o seletor de mês também consultam seus próprios períodos. A consulta usa índices de data para eventos avulsos e carrega as regras de recorrência candidatas. O cálculo final considera o fuso, os eventos de vários dias e as exceções.

O Cronograma consulta seus candidatos para definir a data inicial e depois os eventos do período exibido. A revisão lê candidatos em páginas e mantém apenas a data e os identificadores necessários para a fila, com uma entrada por série. Ao abrir o editor, o Life busca o compromisso e, se necessário, a série. A busca de convidados locais lê apenas os campos de contato da agenda escolhida. Despertadores e agendamento de alertas têm consultas próprias.

As alterações no SQLite invalidam as leituras de eventos. A atualização incremental do Google usa índices de UID e vínculo com a recorrência para ler a família afetada. Uma primeira sincronização, a troca de acesso ou a troca dos lembretes padrão ainda pode exigir reprocessar a agenda remota inteira.

## Importar agendas do Google

Em **Agendas → Importar**, selecione arquivos `.ics` ou os ZIPs exportados pelo Google Agenda. Confira as agendas e toque em **Confirmar importação**. O Life guarda os eventos no aparelho como só visíveis. A importação não sobrescreve registros existentes. Para reconhecer uma agenda em outra exportação, mantenha o nome original do `.ics` dentro do ZIP.

O Life mantém eventos de dia inteiro, fusos, séries e exceções individuais. Ao salvar ou excluir um compromisso recorrente local ou importado, escolha **Este evento**, **Este e os eventos seguintes** ou **Todos os eventos**. O Life aplica a mudança à agenda e aos alertas no aparelho.

## Sincronizar com Google Agenda

Em **Agendas → Google Agenda**, conecte cada conta Google e autorize a leitura. O Life abre com a última cópia local, incluindo o histórico e os eventos futuros. A atualização online acontece em segundo plano ao desbloquear, voltar ao app e periodicamente enquanto ele está aberto. As mudanças disponíveis aparecem depois de gravadas no aparelho. Use **Sincronizar agora** para atualizar manualmente. Alterações de título, horário ou recorrência dos eventos sincronizados são feitas no Google Agenda. A agenda copia os lembretes de tela do evento ou os padrões da agenda, com até 28 dias de antecedência. Avisos por e-mail ficam identificados nos detalhes e são enviados pelo Google. Ajustes em **Notificar** ficam no Life. Use **Usar lembretes do Google** para retomar os avisos sincronizados. Se o Google Agenda também estiver configurado para notificar no aparelho, os dois apps podem avisar. Ao desconectar, a última cópia fica no aparelho.

Em **Detalhes → Mais opções**, eventos sincronizados mostram os nomes e e-mails disponíveis, o organizador, as respostas dos convidados, a conferência, os links dos anexos e o atalho para o evento no Google Agenda. A cor do evento vem da paleta do Google e pode ser ajustada no Life. Os links de anexos respeitam as permissões do Google.

Para enviar eventos, toque em **Permitir criar eventos** na conta Google. Ao criar um evento, escolha uma agenda Google que permita escrita e toque em **Salvar e enviar ao Google**. O evento fica no aparelho e o Life tenta enviá-lo ao sincronizar, inclusive depois de voltar a ficar online. Use **Salvar só no Life** para um evento local. Os envios incluem título, horário, local, descrição e recorrência. Se houver participantes, revise os e-mails e a conta de envio e toque em **Enviar convites**. O Google inclui os convidados no evento e envia os convites. Cada convidado controla quando o evento aparece na própria agenda. Em modo avião, o envio aguarda conexão com a conta confirmada. **Salvar no Google sem convites** mantém os participantes desse cadastro no Life. Alterações futuras de convidados do evento sincronizado são feitas no Google Agenda.

Em **Agendas → Google Agenda**, use **Autorizar Contatos do Google** para pesquisar pelo nome ou pelo e-mail no editor de um evento. Para uma conta de trabalho configurada, **Autorizar diretório da organização** habilita a busca corporativa quando a organização permite. A busca usa nomes, e-mails e fotos da conta da agenda. Quando a foto não estiver disponível, o Life mostra as iniciais. O autocomplete também sugere participantes já salvos na agenda selecionada. Ao escolher um resultado, a foto e o nome disponíveis ficam junto do participante. No APK, você pode autorizar a busca dos Contatos pelo próprio campo **Adicionar participante**. Digitar um e-mail manualmente funciona sem a busca online.

Em **Detalhes** de um novo evento, ative **Gerar link do Google Meet** e toque em **Salvar e enviar ao Google**. Em um evento já sincronizado, o mesmo controle solicita o link naquele evento, ou na série quando a edição é da série. A agenda precisa permitir escrita e Google Meet. O link aparece após o Google concluir a solicitação e o Life sincronizar. Em **Abrir Google Meet**, toque para entrar na sala. Adicionar um Meet a um evento existente mantém os participantes cadastrados no Google Agenda.

Ao criar um compromisso **Fora do escritório**, o Life usa a agenda marcada como **Afetada pelo Fora do escritório** (só uma agenda pode ter essa opção). Sem essa marcação, ele seleciona a agenda principal identificada da conta de trabalho configurada e marca **Recusar apenas novos convites em conflito**. O botão de envio aparece quando a própria conta de trabalho está autorizada a criar eventos. O Google começa a aplicar a regra após receber o bloqueio, preservando as reuniões já marcadas. A opção **Dia inteiro** é enviada como um bloqueio com horários, da meia-noite do primeiro dia à meia-noite depois do último dia.

A conexão usa Google Play services, com o escopo `https://www.googleapis.com/auth/calendar.readonly` para leitura e com a autorização separada `https://www.googleapis.com/auth/calendar.events` para criar eventos. Para a busca de participantes, são usadas autorizações opcionais de leitura `https://www.googleapis.com/auth/contacts.readonly` e `https://www.googleapis.com/auth/directory.readonly`. A foto do próprio perfil usa a permissão opcional `https://www.googleapis.com/auth/userinfo.profile`. No Google Cloud, use um projeto próprio do Life, ative a Google Calendar API e a People API, configure o consentimento e cadastre um cliente OAuth **Android** com o pacote Android efetivo desse build e o SHA-1 do certificado que assina o build usado. Em modo de teste, inclua cada conta entre os usuários de teste. Builds debug e EAS podem ter certificados diferentes. O módulo usa a identificação do pacote e da assinatura, sem segredo OAuth no app.

Teste em um build Android próprio do Life, pois o Expo Go não inclui o módulo `life-google-calendar`. Conecte uma conta com agendas de teste, confira um evento já importado por ZIP e confirme que ele aparece uma vez. Edite e exclua eventos no Google Agenda, sincronize e confira as mudanças na Agenda e no Cronograma. Depois teste outra conta e abra o Life em modo avião para conferir a cópia local. Ative a criação, cadastre um evento em modo avião e sincronize após reconectar. Confira que aparece uma vez no Life e uma vez no Google Agenda. Em um evento de teste, configure avisos de 1, 2 e 3 dias antes no Google e confirme que aparecem no Life. Autorize os Contatos e, se disponível, o diretório da organização. Busque um contato de teste com foto, confirme o convite para uma conta de teste, confira a resposta no Google e sincronize para atualizar a lista no Life.

## Assistente de eventos (ChatGPT)

Abra a aba **Assistente** na barra inferior e toque em **Entrar com ChatGPT**, autorize no navegador e volte ao Life. É necessário um plano elegível ao uso no app e um APK com o módulo nativo (não funciona no Expo Go). A conexão usa o fluxo oficial [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source); não há chave de API, servidor do Life ou fallback pago.

O Assistente abre como chat. As mensagens, as propostas e os detalhes das ferramentas ficam no SQLite, separados por perfil do Life e conexão do ChatGPT. As imagens e os documentos selecionados ficam em arquivos privados do app. Na barra superior, **Nova** começa outra conversa: apaga o histórico local, o resumo e os anexos, preservando eventos já gravados.

O Assistente usa GPT-6.2 Sol com esforço de raciocínio `high` para respostas e ferramentas. A compactação do histórico usa GPT-6 Luna em `low`. Se uma chamada de inferência falhar, o Life tenta mais uma vez com o mesmo modelo e esforço.

O Assistente não corta nada do que você escreve nem do que o modelo responde, e não há limite de tamanho para a mensagem ou para a resposta. Para conter o custo, ele segue o orquestrador do NexAtlas: cada envio leva o resumo da conversa e todas as mensagens desde esse resumo, inteiras. Quando o tamanho estimado passa de cerca de 32 mil tokens, as mensagens mais antigas viram parte do resumo, e as mais recentes (cerca de 6 mil tokens, sempre incluindo a nova) continuam palavra por palavra. Se o resumo falhar, o envio segue com o histórico inteiro, sem derrubar o pedido. A compactação usa a mesma franquia do ChatGPT. Só uma conexão sem nenhum sinal por 3 minutos é encerrada; uma resposta longa que continua chegando nunca é interrompida. O Life envia o contexto de data e fuso, o conteúdo das mensagens e anexos escolhidos e o resultado das consultas que o modelo fizer à agenda. Os contatos do aparelho ficam fora desse contexto. O chat mostra os resumos de raciocínio que o modelo disponibiliza e a entrada e a saída de cada ferramenta.

No campo de mensagem, **Fotos** abre o seletor de fotos do Android, com as fotos recentes, os prints e os álbuns da câmera, sem pedir permissão de acesso à galeria. Escolha quantas fotos quiser (até o máximo do seletor do Android), na ordem em que devem ser lidas. Cada foto é reduzida no aparelho para no máximo 768 px no lado menor e 2048 px no lado maior, o tamanho que o modelo lê, e salva como JPEG nos arquivos privados do app. Cada envio reenvia as fotos das mensagens mais recentes até 60 fotos; as mais antigas seguem só como contagem. **Arquivos** aceita PDF, TXT, MD, CSV, JSON, DOCX, XLSX e PPTX, quantos couberem em 2 MB por mensagem, porque vão dentro do pedido. O botão de microfone usa o reconhecimento local do Android em português, quando disponível, e coloca o texto no campo para revisão. A mensagem enviada contém a transcrição. A permissão do microfone é verificada na entrada do APK nos dispositivos com reconhecimento local.

O Assistente tem dois tipos de ferramenta. As **consultas** rodam na hora e devolvem os dados ao modelo: `life.search` busca compromissos e despertadores por texto (sem diferenciar acentos) e por campos (período, agenda, horário, dia da semana, ligado, status, recorrência e despertador do compromisso); `life.list_calendars` mostra as agendas e os padrões de criação; `life.free_time` encontra horários livres. Os resultados vão com todos os campos inteiros. Um resultado grande vai em páginas de registros inteiros, nunca com um valor cortado, e diz ao modelo como pedir a página seguinte (`offset`). O prompt ensina o modelo a economizar tokens: filtrar em vez de listar tudo, pedir descrições só quando precisa, buscar a próxima página só se for usá-la e não repetir no texto a lista que o cartão de aprovação já mostra. No menu da conta, **Permitir que o Assistente consulte minha agenda** desliga as consultas.

As **alterações** só preparam propostas: `life.create_events`, `life.create_alarms`, `life.update_events`, `life.update_alarms` e `life.delete_records` aceitam quantos itens forem necessários numa só chamada, por exemplo todos os despertadores de um print do app de relógio. Os itens novos recebem os padrões de **Configurações** (agenda preferencial, duração, alertas, som, soneca e aumento gradual). Edições e exclusões usam os ids devolvidos pela busca. O cartão **Revise e aprove** lista cada item com a diferença antes → depois, a agenda e se vai ao Google; dá para desmarcar itens, aprovar os selecionados ou recusar tudo. Nada é gravado, e nada chega ao Google Agenda, antes da aprovação. Na aprovação, cada item confere se o registro mudou desde a proposta e é aplicado separadamente: um item com falha não desfaz os outros. Eventos do Google só têm alertas, status, cor e modalidade alterados pelo Life e não podem ser excluídos por ele. E-mails de convidados ficam só no Life e não geram convites. Para mudar só uma ocorrência ou parte de uma série, o modelo usa `life.edit_event` ou `life.delete_event`, que mantêm a escolha do escopo e o botão de confirmação.

Numa resposta, o modelo pode consultar e propor em até 16 etapas, com várias ferramentas em paralelo; o teto só impede um laço sem fim. Quando a proposta fica pronta, o texto de confirmação é montado pelo próprio Life, sem uma segunda chamada ao modelo.

Um compromisso novo usa duração de uma hora se você omitir o término, vai para a agenda preferencial, segue os padrões de alerta da Agenda e começa como pendente fora do Cronograma. Se pedir um despertador ligado sem informar antecedência, o padrão é 30 minutos. Despertadores avulsos usam o próximo horário válido quando não há data específica, vibram, tocam por cinco minutos e usam soneca de dez minutos e aviso duas horas antes por padrão. Os botões mostram os valores na prévia.

Consultas confirmadas exibem resultados no aparelho. Eles ficam no histórico local e não entram no contexto reenviado ao modelo. Compromissos sincronizados do Google podem ser visualizados. Para editar ou excluir esses registros, use o Google Agenda. A criação pelo chat salva no Life.

No Samsung, teste uma confirmação e um descarte, uma correção de horário em mensagens separadas, uma conversa longa o bastante para gerar o resumo, o ditado e o envio de uma imagem e um PDF. Feche e reabra o app para conferir o histórico. Troque de conta para validar o isolamento das conversas.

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

### Perfis locais no Mac

| Perfil | Finalidade | Assinatura |
| --- | --- | --- |
| `preview-samsung` | Atualizar o Life em aparelhos Android ARM64 | Chave de distribuição do Life |
| `preview` | Gerar o APK universal | Chave de distribuição do Life |
| `development-samsung` | Instalar o Life Dev em aparelhos Android ARM64 | Chave de depuração |

Os perfis do Samsung incluem as bibliotecas `arm64-v8a` e ativam o cache de tarefas do Gradle. O cache é local ao Mac e acelera as compilações seguintes quando as entradas das tarefas são compatíveis.

No Mac já configurado, `~/.config/life-mobile/start-apk-local.zsh` dispara `preview-samsung` em segundo plano e imprime os caminhos do log completo e do resumo. Abra o resumo para ver a etapa, o estado e o percentual estimado. O resumo mostra o tempo decorrido e chega a 100% quando o pacote, a assinatura e a arquitetura foram verificados na pasta temporária e a cópia para o destino passou pela comparação SHA-256. Para o APK universal, passe `--profile preview`. Para o Life Dev, passe `--profile development-samsung`.

Para testar mudanças de telas e regras JavaScript ou TypeScript, instale uma vez o APK **Life Dev** e abra o servidor:

```sh
npm run start:dev -- --tunnel
```

Abra o QR code com o Life Dev. Gere outro APK Dev quando mudar o Kotlin, as permissões ou as dependências nativas. O Life Dev usa o pacote `app.lifemobile.android.dev` e possui dados locais separados do Life. Para testar o Google no Life Dev, cadastre o pacote de desenvolvimento e o SHA-1 da chave de depuração no projeto Google Cloud do Life.

## Teste no Samsung

1. Na entrada do APK, conclua **Configure o Life**. Libere notificações, alarmes exatos, tela de despertar, **Aparecer sobre outros apps** e os canais de despertadores e lembretes. Se o Android restringir a atividade do Life em segundo plano, ajuste a configuração de bateria. O app verifica tudo ao retornar das configurações, antes do login.
2. Crie sua conta. Em **Meu perfil → Vincular minha digital**, confirme sua senha e use o leitor na solicitação do Android. Bloqueie o app e teste o login com digital e com senha. Feche e reabra para conferir a persistência.
3. Em **Agendas**, crie três agendas, uma para cada comportamento. Crie compromissos com horários futuros e ative **Mostrar no cronograma** em um compromisso presencial. Confira o registro nas duas visões. Alterne para dia inteiro, edite e apague um dos compromissos.
4. Programe três despertadores no mesmo horário, com nomes e tempos de toque diferentes. Ative o modo avião e bloqueie a tela. Na tela cheia, toque em **Soneca** no primeiro e **Desativar** no segundo. Deixe o terceiro tocar até entrar sozinho em soneca. Confira se cada soneca voltou no horário configurado. Repita com a tela desbloqueada. Primeiro deixe o Life em segundo plano e depois retire-o da lista de apps recentes. Em ambos os casos confira o toque e os botões da notificação.
5. Repita com um alarme avulso já programado, reinicie o aparelho e aguarde o toque **antes do primeiro desbloqueio**. Após desbloquear, confira o título e o toque personalizado em um novo disparo. Para testar recuperação da fila, interrompa o processo durante o primeiro de três alarmes e confira a ordem e a soneca ao retomá-lo.
6. Cadastre uma série anual que começou no passado e cuja próxima ocorrência esteja a mais de seis meses. Confira o próximo disparo na lista. Valide também a renovação com o Life fechado e em modo avião.

O Life usa `AlarmManager.setAlarmClock` para o toque e recalcula uma reserva de disparos em segundo plano com os dados locais. No Android 13 ou posterior, o Life usa a permissão de alarme exato concedida pelo sistema. No Android 12, confira o acesso especial em **Alarmes e lembretes**. Com o aparelho bloqueado ou a tela apagada, o Life pede a tela cheia pela notificação e também abre a tela do despertador diretamente. Essa abertura direta depende de **Aparecer sobre outros apps**, porque alguns aparelhos, como os Samsung, podem acender a tela e manter só a notificação. Na tela do despertador, deslize a alça para a esquerda para soneca ou para a direita para desativar; as teclas de volume também acionam a soneca. O volume pode subir do silêncio até o volume de alarme do aparelho no tempo escolhido em **Controles avançados → Aumento gradual do volume**, sem alterar o volume configurado no Android. Na lista de despertadores, **Dispensar** pula só o próximo toque, nas 12 horas anteriores. O Life não pausa nenhum outro áudio: música, Spotify e áudios do WhatsApp continuam tocando. Se houver música tocando quando o alarme dispara, ele ignora o aumento gradual e já começa em 100% do volume de alarme escolhido no Android, sem alterá-lo, por 10 segundos. Depois o som para, e a vibração configurada e a tela do despertador continuam. A renovação depende de quando o Android executa o trabalho agendado. Alarmes em espera, em toque e em soneca ficam salvos para recuperação após interrupção. Após uma reinicialização, os horários já programados podem ser rearmados antes do primeiro desbloqueio. Nesse período o alarme usa um título genérico e, se houver toque personalizado, usa o padrão do sistema. O Android não dispara com o aparelho desligado. **Forçar parada** pode cancelar o agendamento até reabrir o Life.
