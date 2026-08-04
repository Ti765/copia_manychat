# Gatilho Instagram — Especificação de Design

**Data:** 2026-08-03
**Status:** aprovado pelo usuário (Partes 1, 2 e 3 + revisão geral)

---

## 1. Objetivo

App próprio que substitui o ManyChat para automação de Instagram, rodando inteiramente em planos gratuitos.

Quando alguém comenta uma palavra-chave num post/reels, ou responde um story, ou manda uma DM com palavra-chave, a pessoa recebe automaticamente uma DM com o link do dono da conta. Opcionalmente, uma IA (Gemini) assume a conversa: responde de forma dinâmica, lembra do histórico de cada pessoa, classifica o contato e envia um acompanhamento se a pessoa sumir. Um módulo adicional — o Qualificador de Leads — roda um formulário de múltipla escolha dentro do próprio direct, pontua as respostas, classifica o lead em frio/morno/quente e encaminha os quentes para o WhatsApp do dono.

Restrição permanente: a pessoa **sempre** inicia o contato. Disparo em massa para base fria é proibido pela Meta e derruba a conta.

---

## 2. Decisões tomadas

| Tema | Decisão |
|---|---|
| Conta do Instagram | Já é profissional (Comercial/Criador) — nenhuma conversão necessária |
| Contas externas | Supabase, Vercel, Meta for Developers e Google AI Studio já existem |
| Organização | 3 fases, cada uma validada em uso real antes da próxima |
| Proteção do painel | Basic Auth (usuário + senha em variável de ambiente) |
| Deploy | Repositório no GitHub conectado à Vercel (deploy automático por push) |
| Testes | TDD na lógica crítica (lista na seção 15); telas e chamadas à Meta validadas em uso real |
| Roteamento de eventos | Roteador único com cascata de prioridade fixa (Abordagem A) |
| Extras do ManyChat aprovados | Caixa de entrada simples, pausar automação por contato, palavra de saída, etiquetas no contato |

### Stack

- Next.js (App Router, TypeScript) + Tailwind, hospedado na Vercel (plano Hobby)
- Supabase (Postgres), acessado somente no servidor com a `service_role`
- API "Instagram com Login do Instagram", base `https://graph.instagram.com`, versão **v25.0** (sem página do Facebook)
- Gemini via `fetch` direto (sem SDK), com `responseSchema`, usando o alias **`gemini-flash-latest`** — nunca uma versão fixa, porque a Google altera qual modelo tem cota no plano gratuito
- pg_cron + pg_net (Supabase) como agendador, porque a Vercel Hobby não tem cron de minuto
- Vitest para os testes

---

## 3. Escopo por fase

### Fase 1 — O motor
Scaffold do Next + schema completo do banco (as 12 tabelas de uma vez, evitando migration posterior) → webhook com validação de assinatura → login/OAuth do Instagram → fila + drenagem + os três agendamentos → painel com automações (criar/editar/duplicar/pausar/excluir), seletor visual de posts, eventos e processamento de comentários antigos → deploy na Vercel → condução passo a passo no painel da Meta → publicação do app → teste real com comentário de outra conta.

**Critério de conclusão:** um comentário real de outra conta gera uma DM entregue, confirmada no banco e no celular.

### Fase 2 — A IA e o acompanhamento
Modo IA por automação + memória da conversa + classificação do contato → painel `/leads` → follow-up automático → painel `/metricas` → e os 4 extras aprovados: caixa de entrada simples, pausar automação por contato, palavra de saída e etiquetas.

### Fase 3 — O qualificador de leads
Construtor de qualificadores (perguntas, opções, pontos, limiares, faixas) → máquina de estados da conversa → resumo por IA → botão do WhatsApp → painel `/qualificadores/leads`.

### Possíveis Fases 4+ (fora do escopo atual, anotados)
Link do direct para a bio (`ig.me/m/usuario?ref=`), resposta padrão para mensagens que não casam nada, menu de perguntas iniciais (ice breakers), gatilho por menção em story.

---

## 4. Arquitetura

Quatro responsabilidades, cada uma num lugar só:

| Peça | Responsabilidade | Onde |
|---|---|---|
| **Borda** | Recebe da Meta e do navegador. Valida assinatura, descarta evento repetido, descarta echo, grava o evento e responde rápido. | `app/api/webhook`, `app/(painel)` |
| **Roteador** | Recebe um evento já validado e decide **quem** responde. Não fala com a Meta nem com o Gemini. Função pura, integralmente testável. | `lib/router.ts` |
| **Motor** | Enfileira, trava, controla a janela de 24h, tentativas, limite de envio, e chama a Meta. | `lib/queue.ts`, `lib/instagram.ts`, `app/api/queue/drain` |
| **Cérebro** | Chama o Gemini (resposta + classificação, intenção, resumo) e cai para a mensagem fixa em qualquer falha. | `lib/ai.ts` |

**Regra que amarra tudo:** nada envia mensagem direto. Todo envio passa pela fila. É isso que garante que evento reentregue pela Meta, dois cliques no painel ou o cron rodando junto com o webhook nunca produzam envio duplicado.

### Fluxo de um comentário

```
Alguém comenta "quero" no reels
   │
   ▼
POST /api/webhook ── valida X-Hub-Signature-256 (HMAC-SHA256 do corpo cru)
   │                 external_id já visto? → 200 e encerra
   │                 é echo (mensagem minha)? → registra e encerra
   ▼
grava em events ──▶ ROTEADOR decide ──▶ insere em queue
   │                                        │
   │ after() do Next dispara a drenagem     │ pg_cron bate a cada minuto
   ▼                                        ▼  (rede de segurança)
POST /api/queue/drain ── trava atômica ── envia ~2/seg, teto 200 DM/h
   │
   ▼
Meta entrega a DM  →  pessoa toca no botão  →  webhook  →  abre janela de 24h
                                                       →  enfileira link + lembrete
```

O `after()` faz o envio parecer instantâneo; o pg_cron garante que nada fica preso quando a Vercel corta a execução em 10 segundos. Os dois podem rodar simultaneamente sem risco, porque a trava da fila é atômica.

---

## 5. Banco de dados

Todas as tabelas com **RLS ligado e nenhuma política** — acesso exclusivo do servidor via `service_role`. O schema inclui `GRANT ALL` para `service_role` em tabelas, sequences e functions do schema `public`, mais `ALTER DEFAULT PRIVILEGES`, cobrindo o caso de o projeto Supabase ter sido criado com "Automatically expose new tables" desmarcado (sem isso: erro `permission denied`).

Todos os horários gravados em UTC. Toda exibição converte para `America/Sao_Paulo` através de um único helper.

### `config` (uma linha)
`id` (fixo), `ig_user_id`, `ig_username`, `ig_name`, `profile_picture_url`, `access_token`, `token_expires_at`, `token_last_refresh_at`, `token_last_error`, `backfill_state` (jsonb — onde o processamento de comentários antigos parou: post e cursor), `created_at`, `updated_at`

### `automations`
`id`, `name`, `is_active`, `trigger_comment`, `trigger_story`, `trigger_dm`, `keywords[]`, `match_type` (`contains` | `exact` | `any`), `media_id` (opcional — post específico), `public_reply_enabled`, `public_reply_variations[]`, `welcome_dm` (pode ser nulo → modo só engajamento), `quick_reply_label`, `link_text`, `link_button_label`, `link_url`, `reminder_enabled`, `reminder_text`, `reminder_delay_minutes`, `ai_enabled`, `ai_business_context`, `ai_followup_enabled`, `ai_followup_after_hours`, `created_at`, `updated_at`

### `followups`
Sequência de envio materializada **no momento em que a janela de 24h abre** (passo 7 da cascata de mensagem, seção 6) — não ao salvar a automação. Isso congela o texto e o link exatamente como estavam quando a pessoa tocou no botão: editar a automação depois não muda mensagens já em curso para quem já entrou no fluxo (correção 20). Campos: `id`, `automation_id`, `contact_id`, `step_order`, `kind` (`link` | `reminder`), `text`, `button_label`, `button_url`, `delay_minutes`

### `contacts`
`id`, `ig_user_id` (**único**), `username`, `first_contact_at`, `last_reply_at` (controla a janela de 24h), `last_message_from_me_at` (controla o follow-by-tempo), `last_automation_id`, `lead_status`, `lead_reason`, `automation_paused`, `paused_at`, `opted_out`, `opted_out_at`, `tags[]`, `created_at`, `updated_at`

`last_reply_at` e `last_message_from_me_at` são datas com finalidades distintas e nunca se confundem (correção 13). `last_automation_id` é atualizado toda vez que uma automação dispara para o contato — pelo passo 4 da cascata de comentário ou pelo passo 8 da cascata de mensagem — e é o que permite o passo 8 saber se uma automação diferente está tentando assumir a conversa (correção 15).

### `conversation_messages`
`id`, `contact_id`, `role` (`user` | `assistant`), `content`, `created_at` — a memória que permite a IA continuar de onde parou semanas depois.

### `queue`
`id`, `contact_id`, `automation_id`, `qualifier_session_id`, `kind` (`public_reply` | `private_reply` | `dm` | `link` | `reminder` | `ai_reply` | `qualifier_question` | `qualifier_final` | `manual`), `comment_id`, `media_id`, `payload` (jsonb), `status` (`pending` | `sending` | `sent` | `failed` | `skipped`), `attempts`, `claimed_at`, `scheduled_for`, `sent_at`, `error`, `requires_open_window`, `created_at`

### `events`
`id`, `external_id` (**único** — normaliza `mid` de mensagem e `comment_id` de comentário num só campo), `type` (`comment` | `message` | `postback` | `echo`), `contact_ig_id`, `handled_by`, `decision`, `raw` (jsonb), `created_at`

### `lead_qualifiers`
`id`, `name`, `is_active`, `trigger_type` (`keyword` | `ai_intent`), `keywords[]`, `intro_message`, `threshold_warm`, `threshold_hot`, `message_cold`, `message_warm`, `message_hot`, `whatsapp_number`, `whatsapp_message`, `allow_requalify_after_days` (nulo = nunca reentra), `created_at`, `updated_at`

### `qualifier_questions`
`id`, `qualifier_id`, `position`, `text`

### `qualifier_options`
`id`, `question_id`, `position`, `label`, `points`

### `lead_qualification_sessions`
`id`, `qualifier_id`, `contact_id`, `current_question_id`, `score`, `status` (`em_andamento` | `concluida` | `abandonada` | `incompleta`), `classification` (`frio` | `morno` | `quente`), `ai_summary`, `misunderstand_count`, `last_question_sent_at`, `completed_at`, `created_at`

### `lead_qualification_answers`
`id`, `session_id`, `question_id`, `option_id`, `raw_text`, `points`, `created_at`

### As seis travas que sustentam o app

1. `queue`: único em **`(comment_id, kind)`** — processar comentários antigos de novo não duplica envio, e resposta pública + resposta privada do mesmo comentário coexistem (correção 1).
2. `queue`: único parcial em `(automation_id, contact_id, COALESCE(media_id, '00000000-0000-0000-0000-000000000000'))` **onde** `kind = 'private_reply'` — uma DM por pessoa por post por automação, independente de quantos comentários ela escreva (correção 2). O `COALESCE` é necessário porque automações disparadas por DM/story não têm post associado (`media_id` sempre nulo) — sem ele, o Postgres trata cada `NULL` como distinto e a trava não pega duplicatas nesse caso (correção 14).
3. `events`: único em `external_id` — evento reentregue pela Meta é descartado na porta, tanto comentário quanto mensagem (correção 11).
4. `lead_qualification_sessions`: único parcial em `(qualifier_id, contact_id)` **onde** `status = 'em_andamento'` — impossível abrir duas sessões.
5. Avanço de pergunta com `WHERE current_question_id = <a que foi lida>` — evento duplicado afeta 0 linhas e o app sabe que já processou. Nunca pula pergunta, nunca conta ponto duas vezes.
6. Trava atômica da fila: `UPDATE ... SET status='sending', claimed_at=now() WHERE status='pending' ... RETURNING` — quem obtém a linha é seu único dono.

---

## 6. O roteador

### Comentário

1. O autor é a própria conta configurada? → ignora. (Sem isso, a resposta pública do robô vira um novo comentário e o app reage a si mesmo em loop.)
2. O contato tem `opted_out`? → nenhuma DM. Resposta pública permanece permitida.
3. O contato tem `automation_paused` (dono assumiu a conversa)? → nenhuma DM automática. Resposta pública permanece permitida.
4. Seleciona entre as automações ativas com `trigger_comment` que casem a palavra-chave, respeitando `media_id` quando configurado. **Desempate:** `exact` ganha de `contains`; entre iguais, a palavra-chave mais longa ganha.
5. Enfileira a **resposta pública**, se ativada, sorteando entre as variações.
6. Enfileira a **resposta privada**, apenas se `welcome_dm` estiver preenchida. Em branco = modo só engajamento: só o comentário público sai, ninguém recebe DM.

A resposta privada usa `recipient` por `comment_id` e fura a janela de 24h (uma vez por comentário, até 7 dias).

### Mensagem (DM comum, resposta de story, toque em botão)

Antes de rotear, a borda descarta evento repetido pelo `external_id` (o `mid` da mensagem).

**Sobre echo:** o app assina apenas `comments` e `messages` — nunca `message_echoes`, que é um campo de assinatura separado (seção 16, verificação 3). Consequência: mensagens enviadas pela própria conta **não chegam ao webhook**, então não existe risco de o app ler a própria mensagem como entrada nem de se auto-pausar depois do primeiro envio automático (correção 21, resolvida por configuração). `last_message_from_me_at` é atualizado pelo motor no momento em que ele confirma um envio, não por evento recebido. A pausa por "dono assumiu a conversa" é sempre explícita: botão no painel (seção 12).

Cascata, parando no primeiro que casar:

| # | Condição | Ação |
|---|---|---|
| 1 | `automation_paused` (dono assumiu) | Só registra. Nada automático responde. |
| 2 | O texto é palavra de saída (`parar`, `sair`, `stop`) | Marca `opted_out`, encerra sessões ativas, envia **uma** confirmação curta |
| 3 | `opted_out` ativo | Só registra |
| 4 | Existe sessão de qualificador `em_andamento` | Trata como resposta de pergunta. **Nunca interrompido.** |
| 5 | O texto é payload `QF:` | Idem (mesma coisa, vindo do botão) |
| 6 | Bate gatilho de qualificador ativo **e** o contato não concluiu esse qualificador (respeitando `allow_requalify_after_days`) | Abre sessão, envia intro + 1ª pergunta |
| 7 | O texto é payload `AUT:<id>` | Abre a janela de 24h e enfileira link + lembrete **daquela** automação |
| 8 | Bate palavra-chave de automação ativa com `trigger_story`/`trigger_dm` | Se a automação encontrada for **diferente** da `last_automation_id`, ela ganha e dispara. Se for a mesma e houver conversa com IA ativa, cai no passo 9. |
| 9 | Existe conversa com modo IA ativo para o contato | Continua a conversa com o Gemini, mesmo sem palavra-chave nova |
| 10 | Nada casou | Registra e não responde. Silêncio é resposta válida. |

**Escopo por fase:** os passos 1 a 3 dependem dos extras aprovados e entram na **Fase 2**. Na Fase 1 a cascata começa no passo 7 (`AUT:<id>`), seguido de 8 e 10 — os passos de qualificador (4 a 6) entram na Fase 3 e o passo 9 na Fase 2. A ordem final é a da tabela acima; ela só fica completa ao fim da Fase 3.

Os prefixos distintos (`QF:` e `AUT:<id>`) impedem que um fluxo roube o clique do outro, e o `<id>` no payload da automação garante que o link enviado seja o da automação correta quando a pessoa tem dois botões na conversa (correção 4).

A ordem dos passos 8 e 9 é o que impede a IA de sequestrar quem deveria receber uma oferta nova — sem isso, o contato que já conversou pela IA ficaria preso nela e nunca receberia uma promoção anunciada com palavra-chave diferente (correção 23, seção 20).

---

## 7. Link direto ou link após o botão

- **Automação sem lembrete** → a primeira DM já leva texto + botão do link. Um toque, encerrado.
- **Automação com lembrete** → a primeira DM leva o botão de resposta rápida. Quando a pessoa toca, a janela de 24h abre e então saem o link e, após o atraso configurado, o lembrete.

Não é preferência estética: sem a pessoa responder, a janela não abre e a Meta não entrega a segunda mensagem.

---

## 8. Motor de envio

### Janela de 24h
A checagem se aplica só a envios do tipo mensagem (`dm`, `link`, `reminder`, `ai_reply`, `qualifier_question`, `qualifier_final`, `manual`). Na hora de enviar, o motor confere se ainda estamos dentro de 24h desde `last_reply_at` (a última mensagem **da pessoa**). Expirou: a linha vira `skipped` com o motivo registrado e **o resto da fila continua andando**. Não é erro, é regra da Meta.

Dois tipos ficam **fora dessa checagem por completo**, cada um com regra própria (correção 16):
- `public_reply` — é resposta a comentário, não passa pela API de mensagens, não existe janela de 24h para ela.
- `private_reply` — não é uma exceção à regra de 24h, é uma regra diferente: usa o prazo de **7 dias desde o comentário**, nunca a última resposta da pessoa.

### Tentativas e falhas (correção 7)
- Erro **temporário** (5xx, 429, rede): até 3 tentativas com espera crescente; depois `failed` com o erro salvo e visível no painel.
- Erro **definitivo** (pessoa bloqueou, comentário apagado, permissão negada): desiste na primeira, sem gastar tentativas.

### Resgate de linha travada
Linha em `sending` há mais de **5 minutos** volta para `pending`. Cobre a execução cortada nos 10 segundos da Vercel depois de travar a linha e antes de confirmar o envio — sem isso, a mensagem fica com dono fantasma e nunca é entregue.

### Ritmo
Lote pequeno por rodada, envios espaçados em ~2 por segundo, e antes de cada envio o motor confere quantas DMs saíram na última hora, respeitando o teto prático de ~200/hora. Chegou no teto, para e deixa para a rodada seguinte. Com o cron de minuto, a fila drena sozinha sem estourar.

### Os três agendamentos (pg_cron + pg_net)

| Frequência | O que faz |
|---|---|
| Todo minuto | Drena a fila |
| Toda hora | Follow-up automático da IA; encerra sessões de qualificador paradas há 48h como `abandonada` |
| Semanal | Renova o token de 60 dias |

Os endpoints são protegidos por `CRON_SECRET` no header `Authorization`. A renovação exige token com mais de 24h de vida — a primeira execução logo após conectar é ignorada em vez de registrar erro falso (correção 12).

---

## 9. Processamento de comentários antigos

Botão no painel. Varre os posts dos últimos 7 dias (limite real da Meta para resposta privada) e, em cada um, **pagina os comentários pelo cursor `after`** até sair da janela de 7 dias — necessário porque as respostas públicas do próprio robô empilham no início da lista e empurram os comentários reais para páginas seguintes.

Os comentários são processados **em paralelo** (`Promise.all`), senão os 10 segundos da Vercel estouram. As travas 1 e 2 da seção 5 garantem que rodar de novo não duplica envio.

**Limitação assumida:** com muitos posts e muitas páginas, uma execução pode não dar conta. O botão processa o que couber, **salva onde parou** e informa: "processei 47 comentários de 3 posts — clique de novo para continuar".

---

## 10. Modo IA

Três usos do Gemini, todos com `responseSchema` (JSON garantido) e alias `gemini-flash-latest`:

1. **Resposta + classificação numa chamada só** (economia de cota): devolve o texto da resposta e o rótulo (`lead_quente` | `curioso` | `suporte` | `spam`) com motivo curto.
2. **Detecção de intenção comercial** no gatilho do qualificador.
3. **Resumo do lead** ao fim do formulário (1 chamada).

O contexto enviado: histórico de `conversation_messages` + a mensagem recebida + o texto livre do negócio escrito pelo dono. As instruções do sistema proíbem explicitamente inventar preço, prazo, desconto ou promoção que não esteja no contexto fornecido.

**Economia de cota (correção 9):** a detecção de intenção só ocorre se existir qualificador ativo com `trigger_type = 'ai_intent'`, e nunca é chamada para mensagem sem texto ou muito curta.

**Fallback obrigatório:** qualquer falha (sem chave, cota estourada, API fora, JSON inválido) cai para a mensagem fixa da automação; se ela estiver em branco, uma frase genérica. A pessoa **nunca** fica sem resposta por erro de IA.

**Follow-up automático:** se ativado na automação, e o dono tiver enviado a última mensagem para alguém que não respondeu depois de X horas (configurável, recomendado abaixo de 24h), a IA gera um acompanhamento curto baseado na conversa.
- **No máximo 1 follow-up por episódio de silêncio**, gravado com data (correção 3 — sem isso o cron horário reenviaria a cada hora indefinidamente, o que é exatamente o comportamento que derruba a conta). O episódio reseta quando a pessoa responde de novo: o cron só considera candidato quem não tem follow-up registrado desde a última resposta dela — assim, quem volta a conversar semanas depois e some outra vez pode receber um novo acompanhamento, mas nunca dois dentro do mesmo silêncio (correção 19).
- Só considera contatos com janela de 24h aberta (correção 10 — evita enfileirar envios que nascem pulados e sujam o painel).

---

## 11. Qualificador de leads

Módulo separado das automações, com aba própria no painel.

**Configuração:** nome, gatilho (palavras-chave ou intenção via IA), mensagem de introdução, perguntas de múltipla escolha em ordem, opções com pontuação, limiares frio/morno/quente, mensagem final de cada faixa, número e mensagem pré-preenchida do WhatsApp (usada só na faixa quente).

**Execução:** ao bater o gatilho, abre sessão e envia intro + 1ª pergunta com um botão de resposta rápida por opção, cada payload prefixado com `QF:`.

**Resposta da pessoa:** aceita o toque no botão **ou** texto digitado — nesse caso compara o texto com o rótulo de cada opção (`contains`, sem diferenciar maiúsculas) antes de desistir, com o mesmo desempate do match de palavra-chave (seção 6): rótulo idêntico ganha de rótulo que só contém o texto digitado, e entre contidos o mais longo ganha — evita ambiguidade quando duas opções têm texto parecido, tipo "Sim" e "Sim, mas depois" (correção 18). Não entendeu: reenvia a pergunta pedindo para escolher uma das opções. **Após 2 tentativas não compreendidas**, encerra com elegância e marca a sessão como `incompleta` (correção 8 — sem limite, a mesma pergunta seria reenviada indefinidamente).

**Abandono:** sessão sem resposta por 48h vira `abandonada` pelo cron horário, liberando a pessoa para futuros qualificadores e para as automações comuns. Sem isso, quem desiste no meio fica preso no passo 4 da cascata para sempre — meses depois, um "oi, tudo bem?" seria respondido com a terceira pergunta do formulário. O painel mostra em qual pergunta cada pessoa desistiu — informação de venda útil: se todos travam na mesma pergunta, ela está afastando gente.

**Conclusão:** soma os pontos das opções escolhidas e classifica pelos limiares configurados: pontuação **maior ou igual** a `threshold_hot` → quente; maior ou igual a `threshold_warm` (e abaixo de `threshold_hot`) → morno; abaixo disso → frio. Os limiares são o piso de cada faixa, nunca o teto (correção 17). **Determinístico, sem IA nessa parte**, para ser previsível e auditável pelo dono. Depois gera um resumo curto com 1 chamada à IA.

**Reentrada:** quem concluiu não reentra no mesmo qualificador, a menos que `allow_requalify_after_days` esteja configurado (correção 3 — sem isso, um "obrigado, quanto fica?" após a conclusão recomeçaria o formulário em loop).

**Ação final:** faixa quente com WhatsApp configurado → botão de link `wa.me/numero?text=mensagem` com a mensagem pré-preenchida (`{respostas}` no texto é substituído pelo resumo). Fora disso → a mensagem de texto configurada para aquela faixa.

---

## 12. Extras aprovados (Fase 2)

| Extra | O que é |
|---|---|
| **Caixa de entrada simples** | Tela de conversa no painel: histórico do contato + campo para responder à mão, respeitando a janela de 24h. Sem isso, um lead quente identificado pela IA exige abrir o Instagram no celular e procurar a pessoa. |
| **Pausar automação por contato** | Botão "assumi esta conversa" que impede qualquer envio automático para aquela pessoa. Também acionado automaticamente pelo echo, quando disponível. Sem isso, o dono e a IA respondem a mesma coisa em paralelo e o robô fica evidente. |
| **Palavra de saída** | `parar`, `sair`, `stop` marcam `opted_out`, encerram sessões e enviam uma confirmação. Proteção da conta: quem pede para parar e continua recebendo denuncia como spam. |
| **Etiquetas no contato** | Etiquetas livres ("cliente", "orçamento enviado", "sem verba"). A classificação da IA é automática e genérica; a etiqueta registra o que o dono sabe. |

---

## 13. Painel

### Rotas

| Rota | Fase | Conteúdo |
|---|---|---|
| `/` | 1 | Status da conexão, contadores, últimos eventos, botão de comentários antigos, aviso de token vencendo |
| `/automacoes` | 1 | Lista com ativo/pausado, duplicar, editar, excluir |
| `/automacoes/nova`, `/automacoes/[id]` | 1 | Editor |
| `/eventos` | 1 | Tudo que chegou e o que o app fez |
| `/conectar` | 1 | Botão "Conectar Instagram" |
| `/leads` | 2 | Contatos classificados, lead quente primeiro, com etiquetas visíveis |
| `/leads/[id]` | 2 | Caixa de entrada do contato: histórico completo, responder à mão, pausar automação, editar etiquetas |
| `/metricas` | 2 | Números, com aviso explícito de que são estimativas do que o app consegue medir |
| `/qualificadores`, `/qualificadores/[id]` | 3 | Construtor de perguntas, opções e pontos |
| `/qualificadores/leads` | 3 | Sessões com filtro por faixa e status |
| `/privacidade`, `/exclusao-de-dados` | 1 | **Públicas, sem senha** — exigidas pela Meta para publicar o app |

Layout: barra lateral fixa à esquerda com navegação e, no pé, a foto e o @ conectados — leitura instantânea de que está tudo de pé. Conteúdo à direita com largura máxima confortável.

**Duplicar automação** cria uma cópia **pausada** e abre a tela de edição dela.

### Editor de automação
Blocos que aparecem conforme as opções são ligadas: Gatilhos → Palavras-chave → Resposta pública → DM de boas-vindas → Link → Lembrete → Modo IA. Cada bloco traz uma linha explicando a consequência real da escolha. Exemplos:

- DM de boas-vindas em branco: *"Sem DM, esta automação só responde o comentário publicamente — ninguém recebe mensagem no direct."*
- Lembrete desligado: *"O link vai já na primeira mensagem. Se ligar o lembrete, a pessoa primeiro toca num botão (é isso que permite o Instagram entregar a segunda mensagem)."*

Os blocos **Link** e **Lembrete** só aparecem depois que a DM de boas-vindas tem texto — sem isso, configurar um lembrete não faria sentido: não existe primeira mensagem para lembrar de nada (correção 22).

**Validação de limites do Instagram (correção 6):** o painel valida em tempo real, com contador na tela, usando os valores confirmados na seção 16 — texto **1000 bytes** (contando bytes, não caracteres, porque acentuada vale 2), texto de template **640 caracteres**, título de botão e de resposta rápida **20 caracteres**, **máximo 13** opções por pergunta e **máximo 3** botões por mensagem. Sem essa validação, a Meta recusa a mensagem no momento do envio e a falha aparece como silêncio.

### Identidade visual

- Fundo branco. Fonte **Montserrat** (Google Fonts, carregada pelo Next), peso 700 em títulos e botões, 400/500 no texto corrido.
- Preto da marca `#0A0A0A` no texto — nunca `#000000`.
- `#1B43FF` reservado para ação e destaque: botão primário, número principal, item ativo da navegação, links. Hover/pressed `#0A27CC`. Cinzas neutros carregam bordas, fundos de cartão e texto secundário — se tudo for azul, nada é azul.
- Estados: **lead quente** azul cheio, **morno** azul sobre fundo muito claro, **frio** cinza; **ativo/pausado** azul/cinza. Todos com rótulo escrito, porque cor sozinha não informa.
- **Vermelho** é a única cor fora da paleta, usada exclusivamente para falha de envio e aviso de token vencendo — precisa gritar, e nenhum tom de azul grita.
- Tudo em português, com data e hora sempre em horário de São Paulo.

**Aviso de token:** faltando menos de 10 dias para `token_expires_at`, ou havendo `token_last_error`, aparece um aviso vermelho no topo do painel com a ação a tomar (reconectar o Instagram). Com renovação semanal, 10 dias dão duas tentativas automáticas de folga. Sem o aviso, o app para de enviar e nada na tela indica isso.

---

## 14. Segurança

### Variáveis de ambiente

| Variável | Uso |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Banco — somente servidor, **nunca** com prefixo `NEXT_PUBLIC` |
| `IG_APP_ID`, `IG_APP_SECRET` | OAuth do Instagram **e** verificação da assinatura do webhook (mesma chave) |
| `WEBHOOK_VERIFY_TOKEN` | Handshake do webhook |
| `CRON_SECRET` | Protege drenagem, manutenção horária e renovação de token |
| `PANEL_USER`, `PANEL_PASSWORD` | Basic Auth do painel |
| `GEMINI_API_KEY` | Fase 2 |
| `APP_URL` | Monta o redirect URI do OAuth |

O **token do Instagram não é variável de ambiente** — vive em `config`, porque é rotativo.

### Defesas

1. Todo evento da Meta é rejeitado se o HMAC-SHA256 do **corpo cru** não conferir com `X-Hub-Signature-256`. Comparação em tempo constante, tanto da assinatura quanto da senha do painel.
2. O que entra de fora (payload do webhook, formulários do painel) é validado na borda com schema declarado. O que já é interno não é revalidado a cada função.
3. Basic Auth aplicado em `proxy.ts` (o novo nome do middleware no Next 16) com **lista explícita de exceções**: `/api/webhook`, `/api/queue/drain`, endpoints de cron, `/privacidade` e `/exclusao-de-dados`. Errar isso faz o worker nunca rodar e o app parecer morto sem motivo aparente.
4. Token, segredos e chave do Gemini nunca aparecem em log, mensagem de erro ou tela de eventos.

### Detalhes do Next 16
`middleware.ts` virou `proxy.ts` (exporta uma função `proxy`). `params`, `searchParams` e `cookies()` são assíncronos — sempre com `await`.

---

## 15. Testes

Vitest, sem banco e sem rede, rodando em segundos. Critério de escolha: **o que quebra sem dar erro na tela.**

1. Match de palavra-chave: `contains`, `exact`, `any`, maiúsculas, acentos, e o desempate (exato > contém; palavra mais longa > mais curta)
2. **O roteador inteiro**, os 10 passos da cascata de mensagem e os 6 do comentário — incluindo automação nova ganhando da conversa com IA
3. Assinatura do webhook: válida, inválida, ausente, corpo alterado
4. Janela de 24h: dentro, fora, e a resposta privada de comentário furando legitimamente
5. Fila: trava atômica, resgate após 5 minutos, 3 tentativas, erro definitivo sem retry, `failed` no fim
6. Pontuação e faixas do qualificador, com atenção a valores **exatamente** no limiar
7. Evento duplicado não conta ponto duas vezes nem pula pergunta
8. Gemini: JSON válido, JSON quebrado, cota estourada, sem chave — os quatro caindo para a mensagem fixa
9. Conversão de horário para São Paulo, incluindo virada de dia
10. Link do WhatsApp: formato do número, texto codificado, `{respostas}` substituído
11. Echo da própria automação nunca pausa a conversa sozinho; só pausa com confirmação de que veio de fora do app
12. Reset do follow-up: contato que respondeu depois de receber um vira elegível para outro no próximo silêncio, mas nunca dois no mesmo silêncio

**Honestidade sobre cobertura:** a trava atômica é uma instrução do banco, e testá-la de verdade exige um banco de verdade. A lógica ao redor é testada sem banco; a trava em si tem um teste de integração contra o Supabase real, executado e mostrado ao dono. Nada é declarado "testado" tendo rodado só na imaginação.

Telas e chamadas à Meta são validadas do único jeito que vale: comentário real de outra conta e DM chegando.

---

## 16. Verificações concluídas na documentação da Meta

As três dúvidas foram fechadas na documentação oficial antes do início da implementação. Duas confirmaram o design; a terceira mudou uma decisão para melhor.

### ✅ 1. O Instagram aceita mensagem com botão de link — `template_type: "button"`

Confirmado: o button template é suportado no Instagram com Login do Instagram, com botões `web_url` e `postback`, de **1 a 3 botões** por mensagem. Formato exato:

```json
{
  "recipient": { "id": "<IGSID>" },
  "message": {
    "attachment": {
      "type": "template",
      "payload": {
        "template_type": "button",
        "text": "Aqui está o link que você pediu 👇",
        "buttons": [
          { "type": "web_url", "url": "https://exemplo.com", "title": "Acessar" }
        ]
      }
    }
  }
}
```

**Ressalva assumida:** a documentação de resposta privada (`recipient.comment_id`) só exemplifica corpo de texto simples, sem confirmar se aceita template. O cliente da API tenta o formato rico e, se a Meta recusar, reenvia como texto puro com o link embutido (degradação graciosa, coberta por teste). Nenhum lead fica sem resposta por causa disso.

### ✅ 2. Limites exatos

| Limite | Valor oficial | Observação |
|---|---|---|
| Mensagem de texto | **1000 bytes** UTF-8 | São **bytes, não caracteres** — cada acentuada ("ç", "ã") consome 2. O validador conta bytes. |
| Texto do button template | **640 caracteres** | |
| Botões por template | **1 a 3** | |
| Respostas rápidas por mensagem | **máximo 13** | Limita o número de opções por pergunta do qualificador |
| Título da resposta rápida | **20 caracteres** (truncado além disso) | |
| Título do botão | não documentado | Adotado **20 caracteres**, o mesmo da resposta rápida, por conservadorismo |

### ✅ 3. Echo: resolvido por configuração, não por código

`message_echoes` é um **campo de assinatura de webhook separado** do `messages`. Como o app assina apenas `comments` e `messages` (seção 19, passo 4), **nenhum evento de echo chega** — é impossível o app ler a própria mensagem como entrada ou se auto-pausar depois do primeiro envio.

Isso resolve a correção 21 sem nenhuma lógica de detecção: a borda não precisa distinguir echo próprio de echo do dono, porque não existe echo. O custo é que a pausa automática ao responder pelo celular não acontece — **"assumi esta conversa" fica sendo botão manual no painel** (seção 12), que era o fallback previsto. Assinar `message_echoes` no futuro exigiria reintroduzir a distinção, e não vale o risco.

### Descobertas adicionais incorporadas

- **Resposta privada: apenas uma por comentário**, por regra da Meta. Confirma a necessidade da trava 1 (seção 5) e significa que a segunda tentativa para o mesmo comentário seria recusada pela própria API.
- **Resposta privada tem limite próprio de 750 chamadas/hora** por conta profissional — bem acima do teto conservador de ~200/hora do app, então o teto do app continua sendo o fator limitante.
- **Tag `human_agent`**: permite resposta humana até **7 dias** após a última mensagem da pessoa, em vez de 24h. Aplicável à caixa de entrada da Fase 2 (seção 12) — amplia bastante a chance de fechar um lead quente que respondeu há dois dias. Não altera nada do envio automático, que segue restrito a 24h.

---

## 17. Limites reais

Nada aqui tem solução técnica, e o app não vai fingir que tem:

- **Não é possível exigir que a pessoa siga a conta** antes de enviar o link — a API não permite verificar seguidor. Só dá para pedir na mensagem.
- **Não é possível saber se a pessoa clicou** em nenhum link (nem o do lembrete, nem o do WhatsApp). O lembrete dispara por tempo, não por comportamento. O painel mostra "enviado", nunca "clicado".
- **Passadas 24h** desde a última mensagem **dela**, o envio é bloqueado pela Meta. Vale para o lembrete, para cada pergunta do qualificador e para o follow-up da IA. Aparece como "pulado" — não é bug.
- **Comentários com mais de 7 dias** não aceitam mais resposta privada.
- **Não é possível comentar em post de outras pessoas**, nem localizar gente por hashtag. Só o que acontece nos posts do dono.
- **Disparo em massa para base fria é proibido** e derruba a conta. Por isso a pessoa sempre inicia.
- **A cota gratuita do Gemini muda** com o tempo, e qual modelo tem cota também — daí o alias `gemini-flash-latest`, nunca versão fixa. Se a IA parar de responder, esse é o primeiro lugar a olhar.
- **Não há flow builder visual.** Fluxos livres arrastando caixas são um app inteiro por si só; o qualificador configurável cobre o caso real (perguntar, ramificar, pontuar, encaminhar).

---

## 18. Endpoints da API (v25.0, base `https://graph.instagram.com`)

| Finalidade | Chamada |
|---|---|
| Login | `https://www.instagram.com/oauth/authorize` com `client_id` = ID do app do **Instagram** e scopes `instagram_business_basic`, `instagram_business_manage_messages`, `instagram_business_manage_comments` |
| Token curto | `POST https://api.instagram.com/oauth/access_token` (troca do `code`) |
| Token longo (60 dias) | `GET /access_token?grant_type=ig_exchange_token` |
| Renovação | `GET /refresh_access_token` (semanal) |
| Perfil | `GET /me?fields=user_id,username,name,profile_picture_url` |
| Enviar mensagem | `POST /{id}/messages` — `recipient` por `comment_id` (resposta privada) ou por `id` (DM normal) |
| Assinar webhooks | `POST /{id}/subscribed_apps?subscribed_fields=comments,messages` (no callback do login) — **nunca** incluir `message_echoes`, ver seção 16 |
| Meus posts | `GET /{id}/media` com `id, media_type, media_url, thumbnail_url, caption, permalink, timestamp` |
| Comentários de um post | `GET /{media-id}/comments` com `id, text, timestamp, username, from` — paginado por `paging.cursors.after` |
| @ de quem mandou DM | `GET /{igsid}?fields=name,username` |

A busca do @ é necessária porque o evento de comentário já traz o usuário, mas o de DM/resposta de story traz apenas o id numérico — sem essa chamada o painel exibe só números. Executada em melhor esforço (falha não trava o resto) sempre que aparece um contato novo sem @ salvo.

---

## 19. Guia da Meta (condução passo a passo, com print em cada tela)

1. Criar o app em developers.facebook.com, tipo **Empresa**, e adicionar o produto Instagram na opção "Configuração da API com login do Instagram".
2. Obter o **ID do app do Instagram** e a **Chave secreta do app do Instagram** (a mesma chave serve para o OAuth e para a assinatura do webhook).
3. Cadastrar o redirect URI `{APP_URL}/api/oauth/callback` em **Casos de uso > API do Instagram > Personalizar > "Configurar o login da empresa no Instagram"**. Não é em "Login do Facebook para Empresas" — produto diferente, e esse é um erro comum que custa horas.
4. Webhook: URL `{APP_URL}/api/webhook`, verify token gerado pelo app, campos `comments` e `messages`.
5. Em **Funções > Testadores do Instagram**, adicionar o @ do dono, que aceita no app do Instagram ou em instagram.com/accounts/manage_access, aba "Convites de testador".
6. Clicar em "Conectar Instagram" no painel e autorizar.
7. **Publicar o app (Ao vivo).** Em modo desenvolvimento o webhook **não** entrega eventos. Para publicar, a Meta exige URL de Política de Privacidade e Categoria preenchida — daí as páginas públicas `/privacidade` e `/exclusao-de-dados`, cadastradas em Configurações > Básico.
8. Testar comentando a palavra-chave de outra conta, acompanhando no banco se o evento chegou e se a DM saiu.

---

## 20. Registro de todas as correções incorporadas

### Rodada 1 — revisão da Parte 2 (consistência interna)

Sessão de qualificador abandonada prendendo a pessoa para sempre (seção 11), follow-up da IA virando perseguição horária (seção 10), mensagem travada em `sending` sem ninguém resgatar (seção 8), erro temporário da Meta sem retry perdendo a mensagem (seção 8), token vencendo em silêncio sem aviso (seção 13), e a **correção 23**: contato que já conversa com a IA ficava preso nela e nunca recebia uma automação nova anunciada com palavra-chave diferente — corrigido pela ordem dos passos 8 e 9 da cascata de mensagem (seção 6).

### Rodada 2 — revisão geral (comparação com o ManyChat + varredura de consistência)

Cinco eram falhas silenciosas — o app pareceria funcionando sem estar.

| # | Quebra | Onde foi corrigida |
|---|---|---|
| 1 | Índice único só em `comment_id` fazia resposta pública e DM se excluírem | Seção 5, trava 1 |
| 2 | Uma pessoa com vários comentários recebia várias DMs | Seção 5, trava 2 |
| 3 | Qualificador reiniciava em loop após conclusão | Seção 11, reentrada |
| 4 | Botão "quero o link" sem identificar a automação enviava o link errado | Seção 6, payload `AUT:<id>` |
| 5 | Formato de mensagem com botão pode não existir no Instagram | Seção 16, verificação 1 |
| 6 | Limites de caracteres do Instagram recusados no envio | Seção 13, validação no editor + seção 16, verificação 2 |
| 7 | Três tentativas para erro que nunca passaria | Seção 8, erro definitivo vs temporário |
| 8 | Qualificador reenviando a mesma pergunta indefinidamente | Seção 11, limite de 2 tentativas |
| 9 | Cota do Gemini consumida por "oi" e figurinha | Seção 10, economia de cota |
| 10 | Follow-up enfileirado já nascendo pulado | Seção 10, só janela aberta |
| 11 | Proteção contra evento repetido cobria só um dos tipos de id | Seção 5, `external_id` |
| 12 | Renovação de token antes de 24h registrava erro falso | Seção 8, agendamentos |
| 13 | Confusão entre "última mensagem minha" e "última mensagem dela" | Seção 5, `contacts` |

### Rodada 3 — auditoria linha a linha (verificação final antes da implementação)

Três eram graves o suficiente para quebrar o app em produção mesmo com o código "certo" implementado — não dependiam de bug de código, dependiam de uma regra ambígua ou incompleta no próprio design.

| # | Quebra | Gravidade | Onde foi corrigida |
|---|---|---|---|
| 14 | Índice único da trava 2 usava `media_id`, que é sempre nulo em automação de DM/story — Postgres não considera dois `NULL` iguais, então a proteção não funcionava para esse caso | 🔴 Grave | Seção 5, trava 2 (`COALESCE`) |
| 15 | Nunca ficou definido quando `contacts.last_automation_id` é atualizado, e o passo 8 da cascata depende dele | 🟡 | Seção 5, `contacts` |
| 16 | Checagem de janela de 24h incluía `public_reply` (que nunca deveria ter janela) e tratava `private_reply` como "exceção" da mesma regra, quando é uma regra de prazo totalmente diferente (7 dias) | 🔴 Grave | Seção 8, Janela de 24h |
| 17 | Pedia para testar o limiar do qualificador "exatamente na borda" sem nunca definir se é inclusivo ou exclusivo | 🟡 | Seção 11, Conclusão |
| 18 | Match de texto digitado contra opção do qualificador não tinha desempate para rótulos parecidos | 🟡 | Seção 11, Resposta da pessoa |
| 19 | "Máximo 1 follow-up por contato" não dizia se resetava quando a pessoa voltava a responder — do jeito que estava, ninguém receberia um segundo acompanhamento nunca mais, mesmo meses depois | 🟡 | Seção 10, Follow-up automático |
| 20 | Tabela `followups` seria gerada "ao salvar a automação" — editar a automação depois deixaria mensagens em curso desatualizadas | 🟡 | Seção 5, `followups` |
| 21 | Sem um jeito de diferenciar "echo da própria automação" de "echo do dono no celular", o app se pausaria sozinho depois da primeira DM automática | 🔴 Grave | Seção 6, Mensagem + seção 16, verificação 3 |
| 22 | Editor permitia configurar lembrete numa automação sem DM de boas-vindas — combinação sem sentido | 🟢 | Seção 13, Editor |

**Total: 28 falhas de lógica encontradas e corrigidas antes de existir uma linha de código.**
