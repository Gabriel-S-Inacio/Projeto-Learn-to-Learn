import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

test('separate logins, role redirects, direct URL protection, public navigation and logout', {
  timeout: 90_000,
  skip: !existsSync(chromePath) && 'Set CHROME_PATH to run the isolated browser test.',
}, async (t) => {
  // No environment files, real credentials, database or external antibot provider.
  const server = await createServer({
    configFile: false, envDir: false, cacheDir: mkdtempSync(join(process.cwd(), 'node_modules', '.vite-access-test-')), plugins: [react()],
    define: {
      'import.meta.env.VITE_TURNSTILE_SITE_KEY': JSON.stringify('isolated-test-key'),
      'import.meta.env.VITE_API_URL': JSON.stringify('http://127.0.0.1:1/api'),
    },
    server: { host: '127.0.0.1', port: 0 },
  })
  let chrome, socket
  t.after(async () => { socket?.close(); chrome?.kill(); await server.close() })
  await server.listen()
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`
  const profile = mkdtempSync(join(tmpdir(), 'ltl-access-test-'))
  chrome = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: 'ignore' })
  const portFile = join(profile, 'DevToolsActivePort')
  for (let i = 0; i < 100 && !existsSync(portFile); i++) await pause(50)
  const port = readFileSync(portFile, 'utf8').split('\n')[0]
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl.replace('localhost', '127.0.0.1'))
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  let id = 0
  const pending = new Map()
  const exceptions = []
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text)
    if (!message.id) return
    const callback = pending.get(message.id)
    pending.delete(message.id)
    message.error ? callback.reject(message.error) : callback.resolve(message.result)
  })
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const next = ++id
    pending.set(next, { resolve, reject })
    socket.send(JSON.stringify({ id: next, method, params }))
  })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  const waitFor = async (expression) => {
    for (let i = 0; i < 100; i++) {
      if (await evaluate(`Boolean(${expression})`)) return
      await pause(50)
    }
    throw new Error(`Timed out: ${expression}`)
  }
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Network.setBlockedURLs', { urls: ['https://*', 'http://localhost:*', 'http://127.0.0.1:1/*'] })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.qaCalls = [];
    window.turnstile = {render: (_element, options) => {setTimeout(()=>options.callback('test-token'),0);return 'test-widget'},remove:()=>{}};
    window.fetch = async (resource, options = {}) => {
      const url = String(resource);
      qaCalls.push({url,method:options.method || 'GET'});
      let body = {}, status = 200;
      const user = role => ({id:1,role,name:'Conta de teste',email:'account@example.test',phone:'11999999999'});
      if(url.endsWith('/auth/me')) {
        const role = sessionStorage.qaRole;
        if(role) body = {user:user(role)};
        else {status=401;body={error:{message:'Faça login'}};}
      } else if(url.endsWith('/auth/login')) {
        if(sessionStorage.qaLoginError) {status=401;body={error:{message:'Credenciais inválidas'}};}
        else {sessionStorage.qaRole=sessionStorage.qaLoginRole;body={user:user(sessionStorage.qaRole)};}
      } else if(url.endsWith('/auth/logout')) sessionStorage.removeItem('qaRole');
      else if(url.includes('/admin/google-calendar')) {
        const calendarState = () => JSON.parse(sessionStorage.qaCalendarState || '{"configured":false,"status":"DISCONNECTED","pending":0}');
        if(url.endsWith('/status')) body=calendarState();
        else if(url.endsWith('/calendars')) body={calendars:[{id:'learntolearn.adm@gmail.com',summary:'Professor',primary:true},{id:'secondary@example.test',summary:'Aulas'}]};
        else if(url.endsWith('/calendar')) {body={...calendarState(),calendarId:JSON.parse(options.body).calendarId};sessionStorage.qaCalendarState=JSON.stringify(body);}
        else if(url.endsWith('/disconnect')) {sessionStorage.qaCalendarState=JSON.stringify({configured:true,status:'DISCONNECTED',pending:0});body={revocationFailed:false};}
        else if(url.endsWith('/sync')) {body={...calendarState(),status:'CONNECTED',pending:0};sessionStorage.qaCalendarState=JSON.stringify(body);}
      }
      else if(url.includes('/schedule')) body={slots:[]};
      else if(url.includes('/admin/billing')) {
        const settings=()=>JSON.parse(sessionStorage.qaBillingSettings||'{"enabled":false,"pixKey":null,"followupIntervalDays":null,"providerConfigured":false}');
        const invoices=()=>JSON.parse(sessionStorage.qaInvoices||'[]');
        if(url.endsWith('/settings')) {if(options.method==='PATCH')sessionStorage.qaBillingSettings=JSON.stringify({...settings(),...JSON.parse(options.body)});body={settings:settings()};}
        else if(url.endsWith('/students')) body={students:[{id:1,name:'Aluno financeiro',email:'student@example.test',plan:{id:2,name:'Trimestral',kind:'TERM',priceCents:35000}}]};
        else if(url.endsWith('/pay')) {sessionStorage.qaInvoices=JSON.stringify(invoices().map(invoice=>({...invoice,status:'PAID',paidAt:new Date().toISOString()})));sessionStorage.qaBillingBlocked='';}
        else if(url.endsWith('/process')) {sessionStorage.qaInvoices=JSON.stringify(invoices().map(invoice=>({...invoice,status:'DELINQUENT',events:[1,2,3].map(attempt=>({id:String(attempt),kind:'FOLLOWUP',attempt,date:'2027-01-10',channel:'EMAIL',status:'FAILED',failureCode:'HTTP_503'}))})));sessionStorage.qaBillingBlocked='true';}
        else if(options.method==='POST') {const input=JSON.parse(options.body),invoice={id:1,userId:input.userId,studentName:'Aluno financeiro',studentEmail:'student@example.test',planName:'Trimestral',dueDate:input.dueDate,amountCents:input.amountCents,status:'OPEN',events:[],paidAt:null};sessionStorage.qaInvoices=JSON.stringify([...invoices(),invoice]);body={invoiceId:1};}
        else body={invoices:invoices(),nextCursor:null};
      }
      else if(url.includes('/billing/me')) body={invoices:JSON.parse(sessionStorage.qaInvoices||'[]').map(({studentName,studentEmail,...invoice})=>invoice),blocked:sessionStorage.qaBillingBlocked==='true',pixKey:sessionStorage.qaInvoices?JSON.parse(sessionStorage.qaBillingSettings||'{}').pixKey:null,nextCursor:null};
      else if(url.includes('/plans')&&!url.includes('/leads')) {
        let plans=JSON.parse(sessionStorage.qaPlans||'null')||[{id:1,name:'Aula avulsa',kind:'SINGLE',periodMonths:null,lessonsPerWeek:null,hoursPerWeek:null,maxLessonMinutes:60,priceCents:null,active:true},{id:2,name:'Trimestral',kind:'TERM',periodMonths:3,lessonsPerWeek:null,hoursPerWeek:null,maxLessonMinutes:60,priceCents:null,active:true}];
        if(options.method==='POST'){const plan={...JSON.parse(options.body),id:plans.length+1};plans.push(plan);body={plan};sessionStorage.qaPlans=JSON.stringify(plans);}
        else if(options.method==='PATCH'){const plan={...JSON.parse(options.body),id:Number(url.split('/').at(-1))};plans=plans.map(item=>item.id===plan.id?plan:item);body={plan};sessionStorage.qaPlans=JSON.stringify(plans);}
        else body={plans:url.includes('/admin/')?plans:plans.filter(plan=>plan.active)};
      }
      else if(url.includes('/account/plan')) body={assignment:sessionStorage.qaAssignment?JSON.parse(sessionStorage.qaAssignment):null};
      else if(url.includes('/students/converted')) body={students:[]};
      else if(url.includes('/leads/stages')) body={stages:[['NEW','Novo lead'],['INTERESTED','Contato realizado'],['SCHEDULED','Aula experimental agendada'],['TRIAL_COMPLETED','Aula experimental realizada'],['PROPOSAL_PRESENTED','Plano apresentado'],['CONVERTED','Matriculado'],['DELINQUENT','Inadimplente/Abandono'],['LOST','Perdido']].map(([code,name],index)=>({code,name,position:index+1,description:'Descrição do catálogo',allowedTransitions:[],allowedCorrections:[]}))};
      else if(url.includes('/leads/automations')) {
        const automations=JSON.parse(sessionStorage.qaAutomations||'null')||['NEW','INTERESTED','SCHEDULED','TRIAL_COMPLETED','PROPOSAL_PRESENTED','CONVERTED','DELINQUENT','LOST'].map(stage=>({stage,enabled:false,channel:'EMAIL',subject:'',body:''}));
        if(options.method==='PATCH') {Object.assign(automations.find(item=>item.stage===url.split('/').at(-1)),JSON.parse(options.body));sessionStorage.qaAutomations=JSON.stringify(automations);}
        body={providerConfigured:false,automations};
      }
      else if(url.includes('/leads/metrics')) body={metrics:{},funnel:{}};
      else if(url.includes('/leads/')&&url.includes('/history')) body={history:JSON.parse(sessionStorage.qaLeadHistory||'[]'),nextCursor:null};
      else if(url.includes('/leads/')&&url.endsWith('/consent')) {const lead=JSON.parse(sessionStorage.qaLead);sessionStorage.qaLead=JSON.stringify({...lead,messageConsent:JSON.parse(options.body).consent});}
      else if(url.includes('/leads/')&&url.endsWith('/plan')) {
        const lead=JSON.parse(sessionStorage.qaLead),input=JSON.parse(options.body),planId=input.planId,planName=planId===2?'Trimestral':null;
        const assignedPlan=input.assignToStudent?{id:planId,name:planName,kind:'TERM',periodMonths:3,lessonsPerWeek:null,hoursPerWeek:null,maxLessonMinutes:60,priceCents:null}:lead.assignedPlan;
        sessionStorage.qaLead=JSON.stringify({...lead,selectedPlanId:planId,planName,assignedPlan});
        if(input.assignToStudent)sessionStorage.qaAssignment=JSON.stringify({plan:assignedPlan,assignedAt:new Date().toISOString()});
      }
      else if(url.includes('/leads/')&&options.method==='PATCH') {
        const lead=JSON.parse(sessionStorage.qaLead),next=JSON.parse(options.body).status;
        sessionStorage.qaLeadHistory=JSON.stringify([{id:'1',previousStatus:lead.status,newStatus:next,origin:'MANUAL',changedAt:new Date().toISOString()}]);
        body={lead:{...lead,status:next,allowedTransitions:next==='INTERESTED'?['SCHEDULED']:[]}};sessionStorage.qaLead=JSON.stringify(body.lead);
      }
      else if(url.endsWith('/leads')&&options.method==='POST') {sessionStorage.qaPublicLead=options.body;body={lead:{created:true}};}
      else if(url.includes('/leads')) {const lead=sessionStorage.qaLead?JSON.parse(sessionStorage.qaLead):null,filter=new URL(url).searchParams.get('status');body={leads:lead&&(!filter||filter===lead.status)?[lead]:[],nextCursor:null};}
      else if(url.includes('/bookings/eligibility')) body=sessionStorage.qaBillingBlocked?{canBook:false,nextLessonType:null,message:'Novas reservas estão bloqueadas por uma pendência financeira.'}:{canBook:true,nextLessonType:'TRIAL'};
      else if(url.includes('/bookings')) body={lessons:[]};
      return new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
    };
  ` })
  await send('Page.navigate', { url: `${origin}/login` })
  await waitFor(`document.querySelector('#login-title')`)
  const visit = async (path, role = '') => {
    await evaluate(`sessionStorage.setItem('qaRole', ${JSON.stringify(role)})`)
    await send('Page.navigate', { url: `${origin}${path}` })
    await waitFor(`window.qaCalls?.some(call => call.url.endsWith('/auth/me')) && !document.body.textContent.includes('Verificando acesso...')`)
  }
  const noAdminRequests = async () => assert.equal(await evaluate(`qaCalls.some(call => call.url.includes('/api/admin/'))`), false)
  for (const path of ['/admin/agenda', '/admin/leads', '/admin/planos', '/admin/financeiro']) {
    await visit(path)
    await waitFor(`location.pathname === '/admin/login' && document.querySelector('#login-title')`)
    await noAdminRequests()
    assert.equal(await evaluate(`document.querySelector('.site-header') === null && document.querySelector('a[href="/cadastro"]') === null`), true)
    await visit(path, 'STUDENT')
    await waitFor(`location.pathname === '/minhas-aulas'`)
    await noAdminRequests()
    await visit(path, 'ADMIN')
    await waitFor(`document.querySelector('.admin-header')`)
    assert.equal(await evaluate('location.pathname'), path)
    assert.equal(await evaluate(`qaCalls.some(call => call.url.includes('/api/admin/'))`), true)
  }
  for (const role of ['STUDENT', 'ADMIN']) {
    for (const path of ['/login', '/admin/login']) {
      await visit(path, role)
      await waitFor(`location.pathname === '${role === 'ADMIN' ? '/admin/agenda' : '/minhas-aulas'}'`)
    }
  }
  // Exercise actual form submission and the existing AuthProvider/signIn path.
  const submitLogin = async (role) => {
    await waitFor(`document.querySelector('.auth-form button[type=submit]')?.disabled === false`)
    await evaluate(`sessionStorage.qaLoginRole = '${role}';
      for (const [selector,value] of [['#login-email','account@example.test'],['#login-password','test-password']]) {
        const input = document.querySelector(selector);
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }`)
    await evaluate(`document.querySelector('.auth-form').requestSubmit()`)
  }
  for (const role of ['STUDENT', 'ADMIN']) {
    for (const path of ['/login', '/admin/login']) {
      await visit(path)
      await submitLogin(role)
      await waitFor(`location.pathname === '${role === 'ADMIN' ? '/admin/agenda' : '/minhas-aulas'}'`)
      assert.equal(await evaluate(`qaCalls.filter(call=>call.url.endsWith('/auth/login')).length`), 1)
    }
  }
  await visit('/admin/login')
  await evaluate(`sessionStorage.qaLoginError = 'true'`)
  await submitLogin('ADMIN')
  await waitFor(`document.querySelector('[role=alert]')?.textContent.includes('Credenciais inválidas')`)
  assert.equal(await evaluate('location.pathname'), '/admin/login')
  await noAdminRequests()
  await evaluate(`sessionStorage.removeItem('qaLoginError')`)
  await visit('/login?redirect=/admin/agenda', 'STUDENT')
  await waitFor(`location.pathname === '/minhas-aulas'`)
  await noAdminRequests()
  await visit('/login?redirect=/agendar&slotId=42', 'STUDENT')
  await waitFor(`location.pathname === '/agendar'`)
  assert.equal(await evaluate('location.search'), '?slotId=42')
  for (const role of ['', 'STUDENT', 'ADMIN']) {
    await visit('/login', role)
    if (role) await waitFor(`location.pathname !== '/login'`)
    await send('Page.navigate', { url: `${origin}/` })
    await waitFor(`document.querySelector('.site-header')`)
    await evaluate(`document.querySelector('.mobile-menu-button').click()`)
    await waitFor(`document.querySelector('#mobile-navigation')`)
    assert.equal(await evaluate(`Array.from(document.querySelectorAll('.site-header a,.site-footer a')).some(link=>link.getAttribute('href')?.startsWith('/admin'))`), false)
  }
  await visit('/admin/agenda', 'ADMIN')
  await waitFor(`document.querySelector('.admin-header__account button')`)
  await evaluate(`document.querySelector('.admin-header__account button').click()`)
  await waitFor(`location.pathname === '/admin/login' && document.querySelector('#login-title')`)
  assert.equal(await evaluate(`document.querySelector('.admin-schedule') === null`), true)

  // Calendar UI uses only safe status data; OAuth credentials never enter this fixture/frontend.
  await visit('/admin/agenda', 'ADMIN')
  await waitFor(`document.querySelector('.calendar-integration')?.textContent.includes('Configuração do Google Cloud pendente')`)
  assert.equal(await evaluate(`Array.from(document.querySelectorAll('.calendar-integration button')).some(button=>button.textContent==='Conectar Google Calendar')`), false)
  await evaluate(`sessionStorage.qaCalendarState=JSON.stringify({configured:true,status:'CONNECTED',accountEmail:'learntolearn.adm@gmail.com',calendarId:'learntolearn.adm@gmail.com',pending:2})`)
  await visit('/admin/agenda','ADMIN')
  await waitFor(`document.querySelector('#google-calendar-selection')?.options.length===2`)
  await evaluate(`const selection=document.querySelector('#google-calendar-selection');selection.value='secondary@example.test';selection.dispatchEvent(new Event('change',{bubbles:true}))`)
  await evaluate(`document.querySelector('.calendar-integration form').requestSubmit()`)
  await waitFor(`document.querySelector('.calendar-integration')?.textContent.includes('Calendário atualizado.')`)
  assert.equal(await evaluate(`JSON.parse(sessionStorage.qaCalendarState).calendarId`),'secondary@example.test')
  for (const width of [320,390,768,1440]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`Calendar UI overflow at ${width}`)
  }
  await evaluate(`sessionStorage.qaCalendarState=JSON.stringify({...JSON.parse(sessionStorage.qaCalendarState),status:'ERROR',pending:1})`)
  await visit('/admin/agenda','ADMIN')
  await waitFor(`document.querySelector('.calendar-integration__status')?.textContent==='Erro'`)
  await evaluate(`Array.from(document.querySelectorAll('.calendar-integration button')).find(button=>button.textContent==='Sincronizar pendentes').click()`)
  await waitFor(`document.querySelector('.calendar-integration__status')?.textContent==='Conectado'`)
  await evaluate(`Array.from(document.querySelectorAll('.calendar-integration button')).find(button=>button.textContent==='Desconectar').click()`)
  await waitFor(`document.querySelector('[role=dialog]')`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`document.querySelector('.calendar-integration__status')?.textContent==='Desconectado' && !document.querySelector('[role=dialog]')`)
  assert.equal(await evaluate(`document.querySelector('#google-calendar-selection')===null`),true)

  await evaluate(`sessionStorage.qaLead=JSON.stringify({id:1,name:'Lead QA',email:'lead@example.test',phone:'11999999999',status:'NEW',source:'FORM',createdAt:new Date().toISOString(),allowedTransitions:['INTERESTED'],allowedCorrections:[]})`)
  await visit('/admin/leads','ADMIN')
  await waitFor(`document.querySelectorAll('.lead-filters select:first-child option').length===9 && document.querySelector('.lead-row')`)
  assert.equal(await evaluate(`document.querySelector('.lead-status').textContent`),'Novo lead')
  await evaluate(`const select=document.querySelector('.lead-row__action select');select.value='INTERESTED';select.dispatchEvent(new Event('change',{bubbles:true}))`)
  assert.equal(await evaluate(`document.querySelectorAll('.lead-column').length`),8)
  assert.equal(await evaluate(`document.querySelector('.lead-status').textContent`),'Novo lead')
  await evaluate(`Array.from(document.querySelectorAll('.lead-row__action button')).find(button=>button.textContent==='Mover').click()`)
  await waitFor(`document.querySelector('.lead-status')?.textContent==='Contato realizado'`)
  await evaluate(`Array.from(document.querySelectorAll('.lead-row__action button')).find(button=>button.textContent==='Histórico').click()`)
  await waitFor(`document.querySelector('.lead-history li')`)
  assert.equal(await evaluate(`document.querySelector('.lead-history').textContent.includes('Novo lead → Contato realizado') && document.querySelector('.lead-history').textContent.includes('Alteração administrativa')`),true)
  // Native drag and drop uses the same persisted transition as the keyboard/mobile action.
  await evaluate(`const card=document.querySelector('.lead-card'),dt=new DataTransfer();card.dispatchEvent(new DragEvent('dragstart',{bubbles:true,dataTransfer:dt}))`)
  await waitFor(`document.querySelector('.lead-column--allowed')`)
  await evaluate(`document.querySelector('.lead-column--allowed').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()}))`)
  await waitFor(`document.querySelector('.lead-status')?.textContent==='Aula experimental agendada'`)
  // A disconnected provider stays visibly unavailable, even with a saved template.
  await evaluate(`document.querySelector('.lead-column header button').click()`)
  await waitFor(`document.querySelector('[role=dialog]')`)
  assert.equal(await evaluate(`document.querySelector('[role=dialog]').textContent.includes('E-mail indisponível')`),true)
  await evaluate(`for(const [selector,value] of [['input:not([type=checkbox])','Olá {{nome}}'],['textarea','Mensagem de teste']]) {const input=document.querySelector('.dialog-card '+selector);Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input),'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}`)
  await evaluate(`document.querySelector('.dialog-card input[type=checkbox]').click()`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`!document.querySelector('[role=dialog]') && JSON.parse(sessionStorage.qaAutomations)[0].enabled`)
  assert.equal(await evaluate(`document.querySelector('.lead-column header button').textContent.includes('Inativas')`),true)
  await evaluate(`Array.from(document.querySelectorAll('.lead-row__action button')).find(button=>button.textContent.startsWith('Comunicações')).click()`)
  await waitFor(`document.querySelector('[role=dialog]')`)
  assert.equal(await evaluate(`document.querySelector('.dialog-card__actions button:last-child').disabled`),true)
  await evaluate(`const input=document.querySelector('.dialog-card textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Consentimento por escrito em formulário');input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.dialog-card input[type=checkbox]').click()`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`!document.querySelector('[role=dialog]') && document.querySelector('.lead-card')?.textContent.includes('Comunicações: autorizadas')`)
  await evaluate(`{const select=document.querySelector('.lead-filters select');select.value='LOST';select.dispatchEvent(new Event('change',{bubbles:true}))}`)
  await waitFor(`document.querySelectorAll('.lead-column').length===1 && !document.querySelector('.lead-card')`)
  await evaluate(`{const select=document.querySelector('.lead-filters select');select.value='';select.dispatchEvent(new Event('change',{bubbles:true}))}`)
  await waitFor(`document.querySelectorAll('.lead-column').length===8 && document.querySelector('.lead-card')`)
  await evaluate(`Array.from(document.querySelectorAll('.lead-card button')).find(button=>button.textContent==='Selecionar plano').click()`)
  await waitFor(`document.querySelector('[role=dialog] select')`)
  await evaluate(`{const select=document.querySelector('.dialog-card select');select.value='2';select.dispatchEvent(new Event('change',{bubbles:true}))}`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`document.querySelector('.lead-row__plan')?.textContent.includes('Trimestral')`)
  assert.equal(await evaluate(`JSON.parse(sessionStorage.qaLead).status`),'SCHEDULED')
  await evaluate(`sessionStorage.qaLead=JSON.stringify({...JSON.parse(sessionStorage.qaLead),status:'CONVERTED',enrolled:true,convertedUserId:1})`)
  await visit('/admin/leads','ADMIN')
  await waitFor(`document.querySelector('.lead-card')`)
  await evaluate(`Array.from(document.querySelectorAll('.lead-card button')).find(button=>button.textContent==='Selecionar plano').click()`)
  await waitFor(`document.querySelector('.dialog-card input[type=checkbox]')`)
  await evaluate(`document.querySelector('.dialog-card input[type=checkbox]').click()`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`document.querySelector('.lead-row__plan')?.textContent.includes('Vínculo do aluno:')`)
  for (const width of [320,390,768,1440]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`Lead stages overflow at ${width}`)
  }
  await visit('/admin/planos','ADMIN')
  await waitFor(`document.querySelectorAll('.plan-card').length===2`)
  await evaluate(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Novo plano').click()`)
  await waitFor(`document.querySelector('.plan-form')`)
  for (const width of [320,390,768,1440]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`Plan editor overflow at ${width}`)
  }
  await evaluate(`{const input=document.querySelector('.plan-form input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Plano QA');input.dispatchEvent(new Event('input',{bubbles:true}))}`)
  await evaluate(`document.querySelector('.plan-form').requestSubmit()`)
  await waitFor(`!document.querySelector('.plan-form') && document.querySelectorAll('.plan-card').length===3`)
  await evaluate(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Editar Plano QA').click()`)
  await waitFor(`document.querySelector('.plan-form')`)
  await evaluate(`{const input=Array.from(document.querySelectorAll('.plan-form label')).find(label=>label.textContent.includes('Mensalidade')).querySelector('input');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'299.99');input.dispatchEvent(new Event('input',{bubbles:true}))}`)
  await evaluate(`document.querySelector('.plan-form').requestSubmit()`)
  await waitFor(`!document.querySelector('.plan-form') && JSON.parse(sessionStorage.qaPlans).some(plan=>plan.priceCents===29999)`)
  await visit('/planos')
  await waitFor(`document.querySelectorAll('.plan-card').length===3`)
  assert.equal(await evaluate(`document.querySelectorAll('.plan-price').length`),1)
  assert.equal(await evaluate(`document.querySelector('.plan-card').textContent.includes('sem contrato')`),true)
  await noAdminRequests()
  await evaluate(`Array.from(document.querySelectorAll('.plan-card button')).find(button=>button.textContent==='Tenho interesse em Trimestral').click()`)
  await waitFor(`document.querySelector('#lead-plan')?.value==='2'`)
  assert.equal(await evaluate('location.pathname'),'/planos')
  await evaluate(`for(const [selector,value] of [['#lead-name','Visitante sem cadastro'],['#lead-email','visitor@example.test'],['#lead-phone','11988888888']]) {const input=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}`)
  await evaluate(`document.querySelector('.lead-capture__form').requestSubmit()`)
  await waitFor(`document.querySelector('.lead-capture [role=status]')?.textContent.includes('Interesse registrado')`)
  assert.equal(await evaluate('JSON.parse(sessionStorage.qaPublicLead).planId'),2)
  assert.equal(await evaluate(`qaCalls.some(call=>call.url.includes('/auth/register')||call.url.includes('/bookings'))`),false)
  for (const width of [320,390,768,1440]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`Public plans overflow at ${width}`)
  }
  await visit('/')
  await waitFor(`document.querySelector('#lead-plan')?.options.length===4`)
  await evaluate(`for(const [selector,value] of [['#lead-name','Primeiro contato'],['#lead-email','contact@example.test'],['#lead-phone','11988888888']]) {const input=document.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}`)
  await evaluate(`document.querySelector('.lead-capture__form').requestSubmit()`)
  await waitFor(`document.querySelector('.lead-capture [role=status]')?.textContent.includes('Interesse registrado')`)
  assert.equal(await evaluate(`Object.hasOwn(JSON.parse(sessionStorage.qaPublicLead),'planId')`),false)
  await visit('/minha-conta','STUDENT')
  await waitFor(`document.querySelector('[aria-label="Meu plano"]')?.textContent.includes('Trimestral')`)
  await visit('/admin/financeiro','ADMIN')
  await waitFor(`document.querySelectorAll('.billing-form').length===2`)
  assert.equal(await evaluate(`document.body.textContent.includes('Rotina automática desativada') && document.body.textContent.includes('Envio de e-mail indisponível')`),true)
  await evaluate(`{const form=document.querySelectorAll('.billing-form')[1],select=form.querySelector('select');select.value='1';select.dispatchEvent(new Event('change',{bubbles:true}));const input=form.querySelector('input[type=date]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'2027-01-10');input.dispatchEvent(new Event('input',{bubbles:true}));}`)
  await evaluate(`document.querySelectorAll('.billing-form')[1].requestSubmit()`)
  await waitFor(`document.querySelector('.billing-invoice')?.textContent.includes('Em aberto')`)
  await evaluate(`{const form=document.querySelector('.billing-form');for(const [selector,value] of [['input:not([type=number]):not([type=checkbox])','pix-tests@example.test'],['input[type=number]','2']]){const input=form.querySelector(selector);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));}form.querySelector('input[type=checkbox]').click();}`)
  await evaluate(`document.querySelector('.billing-form').requestSubmit()`)
  await waitFor(`JSON.parse(sessionStorage.qaBillingSettings||'{}').enabled===true`)
  await waitFor(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Processar vencimentos agora')?.disabled===false`)
  await evaluate(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Processar vencimentos agora').click()`)
  await waitFor(`document.querySelector('.billing-invoice')?.textContent.includes('Novas reservas bloqueadas')`)
  assert.equal(await evaluate(`document.querySelector('.billing-invoice').textContent.includes('Falhou')`),true)
  for (const width of [320,390,768,1440]) {
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert.equal(await evaluate('document.documentElement.scrollWidth<=innerWidth'),true,`Finance UI overflow at ${width}`)
  }
  await visit('/minhas-aulas','STUDENT')
  await waitFor(`document.querySelector('[aria-label="Minhas mensalidades"]')?.textContent.includes('Novas reservas bloqueadas')`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Minhas mensalidades"]').textContent.includes('pix-tests@example.test')`),true)
  await visit('/agendar','STUDENT')
  await waitFor(`document.querySelector('.schedule-feedback')?.textContent.includes('pendência financeira')`)
  await visit('/admin/financeiro','ADMIN')
  await waitFor(`document.querySelector('.billing-invoice button')`)
  await evaluate(`document.querySelector('.billing-invoice button').click()`)
  await waitFor(`document.querySelector('[role=dialog] textarea')`)
  assert.equal(await evaluate(`document.querySelector('.dialog-card__actions button:last-child').disabled`),true)
  await evaluate(`{const input=document.querySelector('.dialog-card textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Pagamento conferido pelo professor');input.dispatchEvent(new Event('input',{bubbles:true}));}`)
  await evaluate(`document.querySelector('.dialog-card__actions button:last-child').click()`)
  await waitFor(`!document.querySelector('[role=dialog]') && document.querySelector('.billing-invoice')?.textContent.includes('Pago')`)
  await visit('/minhas-aulas','STUDENT')
  await waitFor(`document.querySelector('[aria-label="Minhas mensalidades"] .billing-invoice')?.textContent.includes('Pago')`)
  assert.equal(await evaluate(`document.querySelector('[aria-label="Minhas mensalidades"]').textContent.includes('Novas reservas bloqueadas')`),false)
  await visit('/descadastro#lead=1&token=isolated-test-token')
  await waitFor(`Array.from(document.querySelectorAll('button')).some(button=>button.textContent==='Confirmar descadastro')`)
  assert.equal(await evaluate(`qaCalls.some(call=>call.url.includes('/lead-messages/unsubscribe'))`),false)
  await evaluate(`Array.from(document.querySelectorAll('button')).find(button=>button.textContent==='Confirmar descadastro').click()`)
  await waitFor(`document.body.textContent.includes('Descadastro concluído')`)
  assert.equal(await evaluate('location.hash'),'')
  assert.equal(await evaluate(`qaCalls.filter(call=>call.url.includes('/lead-messages/unsubscribe')&&call.method==='POST').length`),1)
  assert.deepEqual(exceptions, [])
})
