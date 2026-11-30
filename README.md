# Learn to Learn English

Plataforma para a jornada do primeiro contato às aulas regulares: interesse público, cadastro de aluno, agenda, reservas, funil comercial, planos e controle financeiro. A aplicação funciona localmente; domínio, hospedagem e envio institucional de e-mail ainda aguardam configuração/homologação.

## Tecnologias e requisitos

- Node.js **24 LTS** e npm (mesma versão principal usada nas imagens Docker).
- Docker Desktop com containers Linux e Compose v2, ou Docker Engine + Compose v2.
- Git e navegador atualizado. Google Chrome é necessário apenas para o teste automatizado de navegador.
- Frontend: React 19, React Router e Vite 8; API REST: Express e TypeScript; banco: PostgreSQL 17 com Drizzle e migrations SQL incrementais.

Não é necessário ter domínio, servidor publicado, conta Google ou Resend para executar os fluxos locais básicos.

## 1. Obter o projeto e instalar dependências

Execute em um terminal, na pasta em que deseja guardar o projeto:

```sh
git clone https://github.com/Gabriel-S-Inacio/Projeto-Learn-to-Learn.git learn-to-learn-web
cd learn-to-learn-web
npm ci
npm --prefix backend ci
```

Use `npm ci` para instalar as versões dos arquivos de lock. Execute os demais comandos deste README na **raiz do repositório**, salvo indicação contrária.

## 2. Configurar o ambiente local

O arquivo de configuração é `.env` na **raiz**. Não crie `backend/.env`; o exemplo dentro de `backend/` é uma referência legada, não uma segunda configuração.

PowerShell (Windows), somente se ainda não existir `.env`:

```powershell
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
```

Linux/macOS, somente se ainda não existir `.env`:

```sh
[ -f .env ] || cp .env.example .env
```

Abra `.env` no editor e preencha os campos abaixo. **Cada máquina deve usar seus próprios valores locais**, sem copiar credenciais de outra pessoa.

| Variável | Configuração para executar localmente |
| --- | --- |
| `AUTH_SECRET` | Gere um segredo aleatório com o comando abaixo e substitua o texto de exemplo. Mínimo de 32 caracteres. |
| `ADMIN_NAME` | Nome da conta administrativa a criar. |
| `ADMIN_EMAIL` | E-mail escolhido para a conta interna de administrador. |
| `ADMIN_PASSWORD` | Senha local definida por você, com pelo menos 8 caracteres. |
| `VITE_API_URL` | `http://localhost:3001/api` |
| `FRONTEND_ORIGIN` | `http://localhost:5173` (deve coincidir exatamente com a URL usada no navegador). |
| `DATABASE_URL` | Mantenha o exemplo para a opção de API local. Dentro do Compose, a conexão é fornecida pelo próprio serviço. |
| `SESSION_COOKIE_SECURE` | `false` para HTTP local; em uma publicação HTTPS, configurar conforme o ambiente. |

Geração do segredo (execute localmente e copie o resultado apenas para seu `.env`):

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

As chaves oficiais de **teste** do Cloudflare Turnstile já estão no exemplo para login/cadastro locais. Elas não oferecem proteção real contra automação e devem ser substituídas por chaves adequadas ao domínio em produção. A chave do frontend se chama `VITE_TURNSTILE_SITE_KEY`; `TURNSTILE_SECRET_KEY` fica somente no servidor.

Deixe `RESEND_API_KEY`, `EMAIL_FROM`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` e `GOOGLE_TOKEN_ENCRYPTION_KEY` vazios enquanto não configurar essas integrações. O sistema não simula uma integração externa ativa.

`.env`, credenciais, dependências e builds não são versionados. Somente variáveis que começam com `VITE_` podem ser disponibilizadas ao frontend: nunca use esse prefixo para segredos.

## 3. Iniciar a aplicação

Escolha **uma** das opções; não inicie duas APIs na mesma porta.

### Opção A — API e PostgreSQL no Docker (recomendada)

Com Docker em execução e o `.env` preenchido:

```sh
docker compose up -d --build postgres backend
docker compose logs --tail 50 backend
```

A inicialização aplica as migrations pendentes, cria o ADMIN se necessário e inicia a API. `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` e `AUTH_SECRET` precisam estar preenchidos para esse caminho funcionar.

Em outro terminal, na raiz, inicie o frontend:

```sh
npm run dev -- --port 5173 --strictPort
```

Abra **http://localhost:5173**. A API deve responder em **http://localhost:3001/api/health** com `{"status":"ok"}`.

### Opção B — PostgreSQL no Docker e API local

```sh
docker compose up -d postgres
npm --prefix backend run db:migrate
npm --prefix backend run db:seed:admin
npm --prefix backend run dev
```

Em outro terminal, na raiz:

```sh
npm run dev -- --port 5173 --strictPort
```

Nesta opção, `DATABASE_URL` aponta para `127.0.0.1:5434`, conforme `.env.example`; a API local usa `PORT=3001`. A porta interna do PostgreSQL no container é 5432.

### Entradas e rotas

| Público/aluno | Administração |
| --- | --- |
| `/` — apresentação e formulário de interesse | `/admin/login` — entrada administrativa |
| `/planos` — catálogo e interesse sem cadastro | `/admin/agenda` — horários e integração Google |
| `/cadastro` e `/login` — conta de aluno | `/admin/leads` — Funil Kanban |
| `/agendar` — consulta; reserva exige login | `/admin/planos` — catálogo e condições |
| `/minhas-aulas` — aulas e próprias mensalidades | `/admin/financeiro` — vencimentos, cobrança e baixa |
| `/minha-conta` — contato, senha e próprio plano | Rotas e operações exigem role `ADMIN` no servidor |

Um novo checkout não contém alunos, reservas, conexões Google ou credenciais de outras máquinas. As migrations criam as etapas do funil e quatro modalidades iniciais, com preços ainda não definidos. O ADMIN é criado com os valores locais acima.

### Se a porta do frontend estiver ocupada

Use, por exemplo, a porta 5187 e ajuste `FRONTEND_ORIGIN=http://localhost:5187` no `.env`:

```sh
npm run dev -- --port 5187 --strictPort
```

Reinicie a API para aplicar o novo CORS. Na opção A, recrie **somente** o serviço da API, preservando o banco:

```sh
docker compose up -d --no-deps backend
```

Use a mesma origem no navegador e na configuração; não misture `localhost` e `127.0.0.1`. `--strictPort` impede que o Vite escolha outra porta silenciosamente. Mudanças em variáveis `VITE_` exigem reiniciar o Vite.

## Administrador e banco

Não existe cadastro público de ADMIN. O comando explícito abaixo cria a conta ou **sincroniza seu nome e senha** com o `.env`, caso já seja ADMIN; ele não promove uma conta STUDENT:

```sh
npm --prefix backend run db:seed:admin
```

Se a API estiver no Docker, o equivalente é:

```sh
docker compose exec backend npm run db:seed:admin
```

O seed de inicialização automática do container preserva as credenciais de um ADMIN existente. Mudar o e-mail do seed para o de um aluno não concede privilégios.

As migrations `0000` a `0012` são incrementais: autenticação/agenda, leads, tipos de aula, notificações, recuperação de senha, slots genéricos, correções do funil, Google Calendar, catálogo/histórico de etapas, automações, planos e financeiro. Nunca reescreva migrations já aplicadas. Para atualizar uma máquina que já usa o projeto:

```sh
npm ci
npm --prefix backend ci
docker compose up -d --build postgres backend
```

Com API local, aplique `npm --prefix backend run db:migrate` antes de reiniciá-la. Atualizações preservam o banco; alterações de credenciais/configuração são específicas de cada máquina.

Para pausar sem remover dados:

```sh
docker compose stop backend postgres
```

O banco de desenvolvimento usa volume persistente. Não apague esse volume para atualizar ou testar o sistema. Dados de execução não são incluídos no Git.

## Fluxos para conhecer e validar

- **Interesse público:** formulário na página inicial ou botão Tenho interesse em `/planos`. Plano opcional; entra como Novo lead sem criar conta, matrícula ou aula. Reenvios não duplicam o contato nem substituem um plano já registrado; um cadastro posterior associa a conta ao mesmo lead.
- **Agenda:** abas Todos/Livres/Reservados, contadores, rótulos/legenda, navegação mensal e estados vazios. Datas de negócio usam America/Sao_Paulo; agenda pública não revela dados de alunos.
- **Aluno:** reserva autenticada, cancelamento e remarcação conforme prazo; início como experimental e acesso às regulares após matrícula. ADMIN também pode atribuir uma aula regular a um aluno matriculado.
- **Funil:** oito etapas, arrastar ou selecionar+Mover, filtros, contato e histórico. Transições são validadas no backend; correções exigem motivo. O aluno não vê o histórico comercial.
- **Planos:** interesse comercial é separado do vínculo efetivo ao aluno matriculado. A avulsa não tem contrato/cota semanal; planos por período têm 3, 6 ou 12 meses. Preços são opcionais: valor por aula na avulsa e mensalidade nos planos por período. O vínculo conserva as condições registradas, mesmo após editar o catálogo. A #031 não adiciona cotas de reserva.
- **Financeiro:** ADMIN registra cada vencimento/valor e dá baixa manual após conferir o pagamento. O aluno consulta apenas suas mensalidades. Rotina começa desativada: informe PIX e intervalo de 1 a 30 dias antes de ativar. Lembrete 7 dias antes, mensagem no vencimento e até três tentativas espaçadas após atraso, auditadas inclusive quando falham/não são enviadas. Após três tentativas sem baixa, novas reservas são bloqueadas no servidor; pagamento libera quando não houver outra mensalidade bloqueada. Aulas confirmadas, cancelamentos e remarcações são preservados. A rotina verifica datas a cada minuto; ativá-la define o calendário financeiro mesmo com envio indisponível.

## Integrações opcionais

### Google Calendar (#025)

Não é necessário habilitá-lo para usar a agenda interna. Para conectar em outra máquina:

1. Configure um projeto no Google Cloud com Calendar API habilitada e cliente OAuth do tipo Web; em modo de teste, autorize a conta do professor na audiência de teste.
2. Cadastre exatamente a URI **http://localhost:3001/api/admin/google-calendar/callback**. Se a URL pública da API mudar, atualize a URI no Google Cloud e no servidor.
3. Preencha no `.env` do servidor: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` e `GOOGLE_CALENDAR_ACCOUNT_EMAIL` (conta autorizada do professor).
4. Gere uma chave exclusiva de criptografia e guarde-a em `GOOGLE_TOKEN_ENCRYPTION_KEY`:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

5. Reinicie/recrie somente a API para ler as variáveis e conecte pelo painel da agenda como ADMIN. Escolha o calendário principal ou outro acessível.

Cada instalação precisa de configuração e autorização próprias. Nunca copie tokens nem reutilize o banco de outra pessoa; não altere a chave de criptografia enquanto houver tokens que dependam dela. Tokens permanecem criptografados no servidor e não entram no frontend.

Reservas confirmadas geram eventos privados; cancelamentos e remarcações são sincronizados por uma fila persistente e idempotente. Falhas não desfazem operações internas; o trabalhador tenta novamente a cada 30 segundos. Desconectar remove as credenciais locais e tenta revogar o acesso. Importação de horários criados no Google e detecção de conflitos com compromissos particulares estão no roadmap.

### E-mail e automações (#030/#029/#032)

Sem `RESEND_API_KEY` e `EMAIL_FROM`, mensagens ficam desabilitadas/auditadas como `SKIPPED`. Reservas e cancelamentos continuam funcionando. A conta Google conectada ao Calendar não configura o remetente de e-mail do sistema.

O adaptador atual usa Resend; o envio real exige remetente autorizado e domínio próprio verificado no provedor. Configure as variáveis apenas no servidor e valide uma entrega real autorizada antes de ativar automações. Não há domínio/remetente de produção incluído neste repositório.

No Funil, aprove e salve os modelos por etapa; eles começam desativados. Variáveis: `{{nome}}`, `{{etapa}}`, `{{plano}}` e `{{descadastro}}`. Registre consentimento explícito; cadastro ou reserva não autorizam mensagens comerciais automaticamente. Há descadastro público, e um canal não configurado não é apresentado como ativo.

Selecione o plano no cartão **antes** de mover a etapa: a fila guarda o nome do plano na transição (ou usa o vínculo existente). Selecionar um interesse isoladamente não envia mensagem. Alterações manuais são processadas após persistência; o trabalhador também verifica a fila a cada 30 segundos. Falhas não desfazem a movimentação.

Confirmação de reserva e cancelamento administrativo usam notificações após a persistência, com auditoria de resultado. WhatsApp continua explicitamente desativado: não há provedor real implementado.

## Testes seguros e builds

**Testes de integração reinicializam suas tabelas. Execute-os somente no profile `test`, nunca apontando para o banco de desenvolvimento.** Use um projeto Compose exclusivo para QA, distinto do ambiente em que você está demonstrando a aplicação:

```sh
docker compose -p learn-to-learn-qa --profile test up --build --abort-on-container-exit --exit-code-from backend-test backend-test
```

O comando sobe apenas `backend-test` e `postgres-test`; usa conexão, segredo e provedores de teste próprios. PostgreSQL utiliza `tmpfs`, sem banco de desenvolvimento nem dados persistentes. Não reutilize o mesmo nome de projeto Compose de uma demonstração que você queira preservar. Migrations são aplicadas antes da suíte, e chamadas externas são simuladas.

Os testes de frontend não precisam de banco:

```sh
npm run test:unit
npm run test:browser
```

O teste de navegador abre um perfil temporário isolado do Chrome, usa respostas simuladas e não carrega `.env`. No Windows, reconhece o caminho padrão de instalação; em outra instalação, informe o executável existente por `CHROME_PATH`.

PowerShell:

```powershell
$env:CHROME_PATH = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
npm run test:browser
```

Linux/macOS (substitua o caminho pelo executável instalado):

```sh
CHROME_PATH=/caminho/para/chrome npm run test:browser
```

Sem Chrome encontrado, o teste de navegador é **pulado**; isso não equivale a uma validação aprovada de UI. Os testes de navegador não substituem QA em navegadores/dispositivos reais, teclado, leitor de tela e contraste.

Builds, sem modificar banco:

```sh
npm --prefix backend run build
npm run build
git diff --check
```

Última validação registrada em **30/11/2026**: **174 testes backend + 6 unitários frontend + 1 teste de navegador = 181 aprovados**, além dos dois builds. Integrações externas foram simuladas na suíte; o fluxo real de reserva gerando evento no Google foi validado separadamente pelo usuário. Envio institucional real e homologação do ambiente publicado permanecem pendentes.

## Solução de problemas

- **API não inicia:** confira Docker em execução, porta 3001 livre, `AUTH_SECRET` e os três campos `ADMIN_*`; consulte `docker compose logs --tail 50 backend`. O serviço Docker usa a porta 3001 e o banco publicado usa 5434.
- **Login/cadastro falha:** confirme as duas chaves de teste Turnstile no exemplo e a URL do frontend exatamente igual a `FRONTEND_ORIGIN`. As chaves de teste não devem ser usadas na publicação.
- **Tela de outro projeto, erro de CORS ou tela em branco:** confira a porta no terminal, use `--strictPort` e a configuração de origem descrita acima. Abra `/admin/login` sem ponto no final da URL. Não execute dois Vite usando o mesmo checkout/cache.
- **E-mail não chega:** sem configuração, `SKIPPED` é esperado; ter Google Calendar conectado não habilita e-mail. Confira o estado do canal no painel e a auditoria.
- **Novas reservas bloqueadas:** confira a etapa e as mensalidades pendentes; a baixa é feita no Financeiro por ADMIN. Editar o funil não contorna uma dívida bloqueada.

## Organização e referências

```text
src/                     Frontend: páginas, componentes, serviços e utilitários
backend/src/             API: auth, agenda/reservas, leads, planos, billing e googleCalendar
backend/migrations/      Migrations SQL incrementais 0000–0012
backend/tests/           Integração e regressão com Vitest/Supertest
tests/                   Teste de navegador com Chrome isolado
docs/                    Evidências e decisões de ciclos anteriores
openapi.yaml             Contratos documentados de reservas do aluno (documentação parcial da API)
.env.example             Modelo público do ambiente local; nunca contém segredos reais
```

Documentos históricos: [privacidade](docs/cycle-4-privacy-audit.md), [leads e analytics](docs/cycle-2-leads-analytics.md), [recuperação de conta](docs/cycle-5-account-recovery.md). Este README descreve o setup atual; referências de arquitetura de ciclos antigos podem refletir versões anteriores.

Pendências de produto/homologação: definição de preços/cargas com o professor, aprovação de modelos de mensagem e remetente institucional (#030), PIX/intervalo de cobrança e aceite do QA. Não há hospedagem, envio real de e-mail, importação Google→plataforma, conflito com agenda particular ou conciliação bancária automática anunciados como concluídos.
