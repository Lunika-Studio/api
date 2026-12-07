import { before, after, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { createClientKey, consume } from '../src/abuse.js';
import { adminMail, buyerMail } from '../src/order-emails.js';
import { turnstileVerifier } from '../src/captcha.js';
import { buildApp } from '../src/build-app.js';
import { readConfig } from '../src/config.js';
import type { Database } from '../src/database.js';
import type { AuthGateway } from '../src/auth-gateway.js';
import type { ShippingGateway } from '../src/shipping-gateway.js';
import type { CreateOrderInput } from '../src/contracts/orders.js';

const pg = new PGlite();
const database: Database = { query: (sql, params) => pg.query(sql, params), transaction: work => pg.transaction(tx => work({ query: (sql, params) => tx.query(sql, params) })) };
const adminId = randomUUID();
const auth: AuthGateway = { async verifyToken(token) { return token === 'admin' ? {id: adminId, email: 'admin@example.test'} : null; }, async inviteByEmail() { throw new Error('unused'); }, async deleteUser() {} };
const shipping: ShippingGateway = { async searchDestinations() { return []; }, async calculate() { return [{courierCode:'jne',courierName:'JNE',service:'REG',description:'Reguler',price:10000,etd:'1-2 day'}]; } };
let app: Awaited<ReturnType<typeof buildApp>>;
let filamentId: string;
let variantId: string;
let sequence = 0;
const ip = () => `10.20.${Math.floor(++sequence / 250)}.${sequence % 250 + 1}`;
const input = (): CreateOrderInput => ({
  address: {name:'Local test',whatsapp:'081234567890',email:'Pembeli@Example.test',street:'Alamat uji lokal',destination:{id:501,label:'Gambir, Jakarta',province:'DKI Jakarta',city:'Jakarta',district:'Gambir',subdistrict:'Gambir',zipCode:'10110'}},
  items:[{slug:'name-keychain',quantity:2,customization:{kind:'name',text:'Ab c',fontKey:'fredoka',bodyFilamentId:filamentId,fontFilamentId:filamentId}}],
  shipping:{courierCode:'jne',service:'REG'},expectedTotal:26000,
});
const create = (body: unknown = input(), key = randomUUID(), token = randomBytes(32).toString('hex')) => ({token,key,response:app.inject({method:'POST',url:'/v1/orders',headers:{'x-order-token':token,'idempotency-key':key},payload:body as object,remoteAddress:ip()})});
const read = (number: string, token: string) => app.inject({url:`/v1/orders/${number}`,headers:{'x-order-token':token},remoteAddress:ip()});
let captchaStrict = false;
const captcha = { async verify(token: string | undefined) { if (!captchaStrict || token === 'good') return 'ok' as const; if (token === 'down') return 'unavailable' as const; return 'failed' as const; } };
const sent: { to: string[]; subject: string; text: string; html?: string }[] = [];
let mailFails = false;
const mailer = { async send(message: { to: string[]; subject: string; text: string; html?: string }) { if (mailFails) throw new Error('smtp down'); sent.push(message); } };
const files = new Map<string, number>();
const uploads: { path: string; bucket?: string; type: string; size: number }[] = [];
let uploadFails = false;
const storage = {
  async upload(path: string, body: Buffer, type: string, bucket?: string) { if (uploadFails) throw new Error('storage down'); uploads.push({ path, bucket, type, size: body.length }); },
  async createUploadToken(path: string) { return `token-${path}`; },
  async exists(path: string) { return files.has(path); },
  async remove(paths: string[]) { for (const path of paths) files.delete(path); },
  async size(path: string) { return files.get(path) ?? null; },
  async createReadUrl(path: string) { return `https://signed.example/${path}`; },
};
const uploadTarget = (number: string, token: string, contentType = 'image/png') => app.inject({method:'POST',url:`/v1/orders/${number}/payment-proof/upload-url`,headers:{'x-order-token':token},payload:{contentType},remoteAddress:ip()});
const submitWith = (number: string, token: string, path: unknown) => app.inject({method:'POST',url:`/v1/orders/${number}/payment-submission`,headers:{'x-order-token':token},payload:{path},remoteAddress:ip()});
/** Alur penuh dari sisi pembeli: minta tempat, "unggah" file, lalu daftarkan sebagai bukti. */
const submit = async (number: string, token: string, size = 1000) => {
  const target = await uploadTarget(number, token);
  if (target.statusCode !== 200) return target;
  files.set(target.json().path, size);
  return submitWith(number, token, target.json().path);
};
const transition = (number: string, body: object) => app.inject({method:'PATCH',url:`/v1/admin/orders/${number}/status`,headers:{authorization:'Bearer admin'},payload:body,remoteAddress:ip()});
before(async () => {
  await pg.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, last_sign_in_at timestamptz); create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);');
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const file of (await readdir(dir)).filter(name=>name.endsWith('.sql')).sort()) await pg.exec(await readFile(new URL(file,dir),'utf8'));
  await pg.query("insert into auth.users(id,email) values ($1,'admin@example.test')",[adminId]);
  await pg.query("insert into public.admin_users(user_id,role) values ($1,'owner')",[adminId]);
  app = await buildApp(readConfig({NODE_ENV:'test',SHIPPING_ORIGIN_ID:'17',SUPABASE_URL:'https://example.supabase.co'}), {database,auth,shipping,storage,mailer,captcha,logger:false});
});
after(async()=>{await app.close();await pg.close();});
beforeEach(async()=>{
  await pg.exec("truncate public.rate_limits; truncate public.orders cascade; truncate public.products cascade; truncate public.shipping_cache; truncate public.order_daily_sequences; update public.shop_settings set checkout_enabled = true;");
  await pg.query('insert into public.shipping_cache(key,payload) values ($1,$2::jsonb)', ['dest:gambir',JSON.stringify([input().address.destination])]);
  const {rows:f} = await pg.query<{id:string}>('select id from public.filaments where active limit 1'); filamentId=f[0].id;
  const {rows:p} = await pg.query<{id:string}>(`insert into public.products(name,slug,price,weight_gram,active,has_customization,customization) values ('Name','name-keychain',7000,100,true,true,'{"pricePerExtraCharacter":500}') returning id`);
  const {rows:v} = await pg.query<{id:string}>("insert into public.product_variants(product_id,sku,stock) values ($1,'TEST',5) returning id",[p[0].id]);variantId=v[0].id;
});
test('checkout recalculates custom price and shipping, snapshots data, hashes token and adds two-digit unique amount',async()=>{
  const c=create(); const response=await c.response; assert.equal(response.statusCode,201,response.body);
  const {order}=response.json();assert.equal(order.subtotal,16000);assert.equal(order.shippingCost,10000);assert.ok(order.uniqueCode>=1&&order.uniqueCode<=99);assert.equal(order.total,26000+order.uniqueCode);
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'2-digit',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const dateCode=['year','month','day'].map(type=>day.find(part=>part.type===type)!.value).join('');
  assert.match(order.number,new RegExp(`^LN[0-9]{2}${dateCode}001$`));
  assert.equal(order.status,'awaiting_payment');assert.equal(order.items[0].customization.text,'Ab c');assert.equal(order.items[0].unitPrice,8000);assert.equal(order.items[0].options.length,3);
  assert.ok(Math.abs(Date.parse(order.expiresAt)-Date.parse(order.createdAt)-3600000)<1000);
  const {rows}=await pg.query<{token_hash:string}>('select token_hash from public.orders');assert.equal(rows[0].token_hash,createHash('sha256').update(c.token).digest('hex'));assert.ok(!response.body.includes(c.token));
  assert.equal((await read(order.number,c.token)).statusCode,200);
  const second=await create().response;assert.equal(second.statusCode,201,second.body);assert.notEqual(second.json().order.total,order.total);assert.ok(second.json().order.number.endsWith('002'));
});
test('creation retries return the same order and reject changed payload or token',async()=>{
  const c=create();const first=await c.response;const second=await create(input(),c.key,c.token).response;assert.equal(second.json().order.number,first.json().order.number);
  const changed=input();changed.address.name='Changed';assert.equal((await create(changed,c.key,c.token).response).statusCode,409);
  assert.equal((await create(input(),c.key).response).statusCode,409);
  assert.equal(Number((await pg.query<{count:string}>('select count(*) from public.orders')).rows[0].count),1);
});
test('unauthorized reads/submissions and client prices or invalid customization are refused',async()=>{
  const c=create();const {order}= (await c.response).json();
  assert.equal((await read(order.number,randomBytes(32).toString('hex'))).statusCode,404);
  assert.equal((await submit(order.number,'bad-token')).statusCode,401);
  assert.equal((await uploadTarget(order.number,randomBytes(32).toString('hex'))).statusCode,404);
  assert.equal((await create({...input(),total:1}).response).statusCode,400);
  const changed=input();changed.expectedTotal=1;assert.equal((await create(changed).response).statusCode,409);
  const old=input();old.items[0].customization=null;assert.equal((await create(old).response).json().error.code,'CUSTOMIZATION_REQUIRED');
  const inactive=input();if(inactive.items[0].customization?.kind==='name') inactive.items[0].customization.bodyFilamentId=randomUUID();assert.equal((await create(inactive).response).json().error.code,'FILAMENT_UNAVAILABLE');
});
test('declaring payment is idempotent and never marks paid, even beyond original expiry',async()=>{
  const c=create();const {order}=(await c.response).json();
  const submitted=await submit(order.number,c.token);assert.equal(submitted.json().order.status,'payment_verification');assert.equal(submitted.json().order.paidAt,null);
  assert.equal((await submitWith(order.number,c.token,'repeat')).statusCode,200);
  await pg.query("update public.orders set expires_at=now()-interval '1 hour'");
  assert.equal((await read(order.number,c.token)).json().order.status,'payment_verification');
  assert.equal(Number((await pg.query<{count:string}>("select count(*) from public.order_status_history where to_status='payment_verification'")).rows[0].count),1);
});
test('expired order restores reserved stock once and cannot declare payment',async()=>{
  await pg.exec('update public.products set track_stock=true');const body=input();body.items[0].variantId=variantId;
  const c=create(body);const r=await c.response;assert.equal(r.statusCode,201,r.body);const {order}=r.json();
  assert.equal((await pg.query<{stock:number}>('select stock from public.product_variants')).rows[0].stock,3);
  await pg.exec("update public.orders set expires_at=clock_timestamp()-interval '1 second'");
  assert.equal((await read(order.number,c.token)).json().order.status,'expired');
  assert.equal((await submit(order.number,c.token)).statusCode,409);
  await read(order.number,c.token);assert.equal((await pg.query<{stock:number}>('select stock from public.product_variants')).rows[0].stock,5);
});
test('stock failures roll back the order, snapshots and history',async()=>{
  await pg.exec('update public.products set track_stock=true');const body=input();body.items[0].variantId=variantId;body.items[0].quantity=6;body.expectedTotal=58000;
  const r=await create(body).response;assert.equal(r.json().error.code,'OUT_OF_STOCK');
  assert.equal(Number((await pg.query<{count:string}>('select count(*) from public.orders')).rows[0].count),0);
  assert.equal((await pg.query<{stock:number}>('select stock from public.product_variants')).rows[0].stock,5);
});
test('only an admin can verify, then shipping requires tracking before completion',async()=>{
  const c=create();const {order}=(await c.response).json();
  assert.equal((await transition(order.number,{status:'shipped',trackingNumber:'X'})).statusCode,409);
  await submit(order.number,c.token);
  const forbidden=await app.inject({method:'PATCH',url:`/v1/admin/orders/${order.number}/status`,payload:{status:'in_production'},remoteAddress:ip()});assert.equal(forbidden.statusCode,401);
  const approved=await transition(order.number,{status:'in_production'});assert.equal(approved.statusCode,200,approved.body);assert.ok(approved.json().order.paidAt);
  assert.equal((await transition(order.number,{status:'completed'})).statusCode,409);
  assert.equal((await transition(order.number,{status:'shipped'})).statusCode,422);
  assert.equal((await transition(order.number,{status:'shipped',trackingNumber:'TEST-RESI'})).statusCode,200);
  assert.equal((await transition(order.number,{status:'completed'})).json().order.status,'completed');
});
test('admin cancellation restores stock and requires a reason',async()=>{
  await pg.exec('update public.products set track_stock=true');const body=input();body.items[0].variantId=variantId;
  const c=create(body);const {order}=(await c.response).json();assert.equal((await transition(order.number,{status:'cancelled'})).statusCode,422);
  assert.equal((await transition(order.number,{status:'cancelled',note:'Permintaan pembeli'})).json().order.status,'cancelled');
  assert.equal((await pg.query<{stock:number}>('select stock from public.product_variants')).rows[0].stock,5);
});
test('all 99 active unique totals are reserved, expired ones free their slots',async()=>{
  await pg.query(`insert into public.orders(order_number,token_hash,idempotency_key,request_hash,customer_name,whatsapp,shipping_address,status,subtotal,shipping_cost,payment_unique_code)
    select 'LN-'||lpad(to_hex(code),12,'0'),lpad(to_hex(code),64,'0'),gen_random_uuid(),repeat('a',64),'Fixture','0812'||lpad(code::text,8,'0'),'Alamat fixture untuk test','awaiting_payment',16000,10000,code from generate_series(1,99) code`);
  const full=await create().response;assert.equal(full.json().error.code,'PAYMENT_CODE_BUSY');
  await pg.exec("update public.orders set expires_at=clock_timestamp()-interval '1 second'");
  assert.equal((await create().response).statusCode,201);
});

test('daily sequence spans different products independently of the random two-digit code',async()=>{
  const first=await create().response;assert.equal(first.statusCode,201,first.body);
  await pg.exec("insert into public.products(name,slug,price,weight_gram,active) values ('Other','other',20000,100,true)");
  const body=input();body.items=[{slug:'other',quantity:1,customization:null}];body.expectedTotal=30000;
  const second=await create(body).response;assert.equal(second.statusCode,201,second.body);assert.ok(second.json().order.number.endsWith('002'));
  assert.match(second.json().order.number,/^LN\d{11}$/);
});
test('destination labels come from provider cache and internal admin notes are not sent to guests',async()=>{
  const body=input();body.address.destination.label='Tampered location';
  const c=create(body);const response=await c.response;assert.equal(response.statusCode,201,response.body);const {order}=response.json();
  assert.equal(order.destination.label,'Gambir, Jakarta');assert.ok(!order.shippingAddress.includes('Tampered'));
  await submit(order.number,c.token);
  const admin=await transition(order.number,{status:'in_production',note:'Internal review note'});
  assert.ok(admin.json().order.history.some((h:{note:string})=>h.note==='Internal review note'));
  assert.ok((await read(order.number,c.token)).json().order.history.every((h:{note:string})=>h.note===''));
});
test('simultaneous retries create one order and reserve one daily sequence number',async()=>{
  const token=randomBytes(32).toString('hex');const key=randomUUID();
  const responses=await Promise.all([create(input(),key,token).response,create(input(),key,token).response]);
  assert.ok(responses.every(r=>r.statusCode===200||r.statusCode===201),responses.map(r=>r.body).join('\n'));
  assert.equal(responses[0].json().order.number,responses[1].json().order.number);
  assert.equal((await pg.query<{last_number:number}>('select last_number from public.order_daily_sequences')).rows[0].last_number,1);
});

test('payment proof needs a real uploaded file made for this order, within the size limit',async()=>{
  const c=create();const {order}=(await c.response).json();
  assert.equal((await submitWith(order.number,c.token,undefined)).statusCode,400);
  const target=(await uploadTarget(order.number,c.token)).json();
  assert.match(target.uploadUrl,/^https:\/\/example\.supabase\.co\/storage\/v1\/object\/upload\/sign\/payment-proofs\//);
  assert.equal((await uploadTarget(order.number,c.token,'image/gif')).statusCode,400);
  const notUploaded=await submitWith(order.number,c.token,target.path);assert.equal(notUploaded.json().error.code,'PROOF_NOT_UPLOADED');
  assert.equal((await submitWith(order.number,c.token,'other/1.png')).json().error.code,'INVALID_PATH');
  files.set(target.path,4*1024*1024);assert.equal((await submitWith(order.number,c.token,target.path)).json().error.code,'PROOF_TOO_LARGE');
  assert.equal((await read(order.number,c.token)).json().order.status,'awaiting_payment');
  files.set(target.path,2000);
  const ok=await submitWith(order.number,c.token,target.path);assert.equal(ok.statusCode,200,ok.body);
  assert.equal(ok.json().order.status,'payment_verification');assert.equal(ok.json().order.hasPaymentProof,true);
  assert.equal(Number((await pg.query<{count:string}>('select count(*) from public.payment_proofs')).rows[0].count),1);
  assert.equal((await uploadTarget(order.number,c.token)).statusCode,409);
});
test('admin can read the proof, and confirm payment directly without one',async()=>{
  const c=create();const {order}=(await c.response).json();
  const none=await app.inject({url:`/v1/admin/orders/${order.number}/payment-proof`,headers:{authorization:'Bearer admin'},remoteAddress:ip()});assert.equal(none.statusCode,404);
  await submit(order.number,c.token);
  const url=await app.inject({url:`/v1/admin/orders/${order.number}/payment-proof`,headers:{authorization:'Bearer admin'},remoteAddress:ip()});
  assert.equal(url.statusCode,200);assert.match(url.json().url,/^https:\/\/signed\.example\//);
  assert.equal((await app.inject({url:`/v1/admin/orders/${order.number}/payment-proof`,remoteAddress:ip()})).statusCode,401);
  const direct=create();const second=(await direct.response).json().order;
  const confirmed=await transition(second.number,{status:'in_production',note:'Notifikasi bayar sudah masuk'});assert.equal(confirmed.statusCode,200,confirmed.body);assert.ok(confirmed.json().order.paidAt);
});

test('buyer can read only their own payment proof',async()=>{
  const c=create();const {order}=(await c.response).json();
  const read1=(token:string)=>app.inject({url:`/v1/orders/${order.number}/payment-proof`,headers:{'x-order-token':token},remoteAddress:ip()});
  assert.equal((await read1(c.token)).statusCode,404);
  await submit(order.number,c.token);
  assert.match((await read1(c.token)).json().url,/^https:\/\/signed\.example\//);
  assert.equal((await read1(randomBytes(32).toString('hex'))).statusCode,404);
  assert.equal((await read1('bad')).statusCode,401);
});

test('emails go to the buyer on each status change and to admins on new orders and proofs',async()=>{
  sent.length=0;
  const c=create();const {order}=(await c.response).json();
  assert.equal(order.email,'pembeli@example.test');
  assert.deepEqual(sent.map(m=>m.to),[['admin@example.test']],'a new order alone never emails the typed address');
  sent.length=0;
  await submit(order.number,c.token);
  assert.deepEqual(sent.map(m=>m.to),[['pembeli@example.test'],['admin@example.test']]);
  assert.match(sent[0].subject,new RegExp(order.number));assert.ok(sent[0].text.includes('Rp 26.'));
  assert.ok(!sent[0].text.includes(c.token),'the checkout token itself must never be emailed');
  const linked=/\/pesanan\/(LN\d+)#([a-f0-9]{64})/.exec(sent[0].text);
  assert.ok(linked&&linked[1]===order.number&&linked[2]!==c.token,'the email link carries a fresh token');
  assert.equal((await read(order.number,linked![2])).statusCode,200,'the emailed token opens the order from any device');
  assert.equal((await read(order.number,'f'.repeat(64))).statusCode,404);
  assert.equal((await read(order.number,linked![2].replace(/^./,ch=>ch==='a'?'b':'a'))).statusCode,404);
  sent.length=0;
  await transition(order.number,{status:'in_production'});
  await transition(order.number,{status:'shipped',trackingNumber:'RESI123'});
  await transition(order.number,{status:'completed'});
  assert.deepEqual(sent.map(m=>m.to),[['pembeli@example.test'],['pembeli@example.test'],['pembeli@example.test']]);
  assert.ok(sent[1].text.includes('RESI123'));
});
test('a mail outage never blocks orders, and bad or missing emails are refused',async()=>{
  mailFails=true;
  try{
    const c=create();const r=await c.response;assert.equal(r.statusCode,201,r.body);
    assert.equal((await submit(r.json().order.number,c.token)).statusCode,200);
  }finally{mailFails=false;}
  for(const email of [undefined,'bukan-email','a@b']){
    const body=input() as unknown as {address:Record<string,unknown>};if(email===undefined)delete body.address.email;else body.address.email=email;
    assert.equal((await create(body).response).statusCode,400,String(email));
  }
});

const withContact=(email:string,whatsapp:string)=>{const body=input();body.address.email=email;body.address.whatsapp=whatsapp;return body;};
const makeFrom=(remote:string)=>(body:object)=>app.inject({method:'POST',url:'/v1/orders',headers:{'x-order-token':randomBytes(32).toString('hex'),'idempotency-key':randomUUID()},payload:body,remoteAddress:remote});
test('pending orders are capped per email, and expired ones free the cap',async()=>{
  await pg.exec('truncate public.rate_limits');
  const make=makeFrom('10.77.0.1');
  for(let i=0;i<3;i+=1)assert.equal((await make(withContact('sama@example.test',`08120000000${i}`))).statusCode,201,`email ${i}`);
  const byEmail=await make(withContact('SAMA@example.test','081200000009'));
  assert.equal(byEmail.statusCode,429);assert.equal(byEmail.json().error.code,'TOO_MANY_PENDING_ORDERS');
  await pg.exec("update public.orders set expires_at=clock_timestamp()-interval '1 second'");
  assert.equal((await make(withContact('sama@example.test','081200000013'))).statusCode,201,'expired orders free the caps');
});
test('pending orders are capped at five per network across different contacts',async()=>{
  await pg.exec('truncate public.rate_limits');
  const make=makeFrom('10.77.0.2');
  for(let i=0;i<5;i+=1)assert.equal((await make(withContact(`n${i}@example.test`,`08121000000${i}`))).statusCode,201,`network ${i}`);
  const blocked=await make(withContact('n9@example.test','081210000099'));
  assert.equal(blocked.statusCode,429);assert.equal(blocked.json().error.code,'TOO_MANY_PENDING_ORDERS');
  assert.equal((await makeFrom('10.77.0.3')(withContact('n9@example.test','081210000099'))).statusCode,201,'another network is unaffected');
});
test('whatsapp numbers are capped across different emails and networks',async()=>{
  for(let i=0;i<3;i+=1)assert.equal((await create(withContact(`a${i}@example.test`,'081299999999')).response).statusCode,201);
  const blocked=await create(withContact('a9@example.test','081299999999')).response;
  assert.equal(blocked.json().error.code,'TOO_MANY_PENDING_ORDERS');
});
test('the real client address is only trusted with the shared secret, and is stored only as a hash',async()=>{
  const key=createClientKey('x'.repeat(24));
  const fake=(headers:Record<string,string>,ip='10.0.0.1')=>({ip,headers} as unknown as import('fastify').FastifyRequest);
  const direct=key(fake({}));
  assert.equal(key(fake({'x-lunika-client-ip':'203.0.113.9'})),direct,'no secret: header ignored');
  assert.equal(key(fake({'x-lunika-proxy-secret':'salah'.padEnd(24,'x'),'x-lunika-client-ip':'203.0.113.9'})),direct,'wrong secret: header ignored');
  const a=key(fake({'x-lunika-proxy-secret':'x'.repeat(24),'x-lunika-client-ip':'203.0.113.9'}));
  const b=key(fake({'x-lunika-proxy-secret':'x'.repeat(24),'x-lunika-client-ip':'203.0.113.10'}));
  assert.notEqual(a,direct);assert.notEqual(a,b);
  assert.equal(key(fake({'x-lunika-proxy-secret':'x'.repeat(24),'x-lunika-client-ip':'bukan-ip'})),direct,'invalid address ignored');
  assert.match(a,/^[0-9a-f]{32}$/);assert.ok(!a.includes('203'));
});
test('the usage counter allows up to the limit per window and then refuses',async()=>{
  await pg.exec('truncate public.rate_limits');
  const results=[];for(let i=0;i<4;i+=1)results.push((await consume(database,'tes',3,600)).allowed);
  assert.deepEqual(results,[true,true,true,false]);
  assert.equal((await consume(database,'lain',3,600)).allowed,true);
});

test('creating an order needs a valid captcha token, but retrying a finished order does not',async()=>{
  captchaStrict=true;
  try{
    const token=randomBytes(32).toString('hex');const key=randomUUID();
    const send=(captchaToken?:string)=>app.inject({method:'POST',url:'/v1/orders',headers:{'x-order-token':token,'idempotency-key':key,...(captchaToken?{'x-turnstile-token':captchaToken}:{})},payload:input(),remoteAddress:ip()});
    assert.equal((await send()).json().error.code,'CAPTCHA_FAILED');
    assert.equal((await send('palsu')).statusCode,403);
    const down=await send('down');assert.equal(down.statusCode,503);assert.equal(down.json().error.code,'CAPTCHA_UNAVAILABLE');
    assert.equal(Number((await pg.query<{count:string}>('select count(*) from public.orders')).rows[0].count),0,'nothing is created without a valid token');
    const created=await send('good');assert.equal(created.statusCode,201,created.body);
    const retry=await send();assert.equal(retry.statusCode,200,'the finished order is returned without a fresh token');
    assert.equal(retry.json().order.number,created.json().order.number);
  }finally{captchaStrict=false;}
});
test('the Turnstile verifier treats missing tokens, rejections and outages differently',async()=>{
  let calls=0;let body:URLSearchParams|undefined;
  const make=(reply:()=>Promise<Response>)=>turnstileVerifier('rahasia',(async(_url:unknown,init?:RequestInit)=>{calls+=1;body=init?.body as URLSearchParams;return reply();}) as typeof fetch);
  assert.equal(await make(async()=>Response.json({success:true})).verify(undefined,'1.2.3.4'),'failed');assert.equal(calls,0,'no network call without a token');
  assert.equal(await make(async()=>Response.json({success:true})).verify('t','1.2.3.4'),'ok');
  assert.equal(body?.get('secret'),'rahasia');assert.equal(body?.get('response'),'t');assert.equal(body?.get('remoteip'),'1.2.3.4');
  assert.equal(await make(async()=>Response.json({success:false})).verify('t','1.2.3.4'),'failed');
  assert.equal(await make(async()=>new Response('x',{status:500})).verify('t','1.2.3.4'),'unavailable');
  assert.equal(await make(async()=>{throw new Error('offline');}).verify('t','1.2.3.4'),'unavailable');
});

test('names with markup or links are refused, ordinary names with accents and punctuation are accepted',async()=>{
  for(const name of ['<b>klik</b>','http://jahat.example/x','Halo\nBaris baru','Beli: gratis!!! bit.ly/x']){
    const body=input();body.address.name=name;assert.equal((await create(body).response).statusCode,400,name);
  }
  for(const name of ["Siti Nurhaliza","José O'Brien-Smith, Jr.","Ahmad Fauzi 2"]){
    const body=input();body.address.name=name;body.address.email=`${randomUUID()}@example.test`;body.address.whatsapp=`0813${String(Math.floor(Math.random()*1e8)).padStart(8,'0')}`;
    const r=await create(body).response;assert.equal(r.statusCode,201,`${name}: ${r.body}`);
  }
});
test('one address receives a limited number of buyer emails per day',async()=>{
  await pg.exec('truncate public.rate_limits');sent.length=0;
  const c=create();const {order}=(await c.response).json();
  await submit(order.number,c.token);
  for(let i=0;i<14;i+=1) await consume(database,`mail-buyer:${(await import('node:crypto')).createHash('sha256').update('pembeli@example.test').digest('hex')}`,12,86400);
  sent.length=0;
  await transition(order.number,{status:'in_production'});
  assert.equal(sent.filter(m=>m.to.includes('pembeli@example.test')).length,0,'over the daily limit the buyer email is skipped, the order still moves on');
  assert.equal((await read(order.number,c.token)).json().order.status,'in_production');
});

test('simultaneous orders cannot slip past the pending cap for one email',async()=>{
  await pg.exec('truncate public.rate_limits');
  const email='serempak@example.test';
  const results=await Promise.all(Array.from({length:6},(_,i)=>{
    const body=withContact(email,`08133000000${i}`);
    return app.inject({method:'POST',url:'/v1/orders',headers:{'x-order-token':randomBytes(32).toString('hex'),'idempotency-key':randomUUID()},payload:body,remoteAddress:`10.88.0.${i+1}`});
  }));
  const codes=results.map(r=>r.statusCode).sort();
  assert.deepEqual(codes,[201,201,201,429,429,429],results.map(r=>r.body.slice(0,80)).join(' | '));
  assert.equal(Number((await pg.query<{count:string}>("select count(*) from public.orders where lower(email)=$1 and status='awaiting_payment'",[email])).rows[0].count),3);
});

test('emails come as branded HTML with a plain-text twin, escape buyer text, and carry only a fresh link token (never the checkout token)',async()=>{
  sent.length=0;
  const body=input();body.address.name="Siti O'Brien";
  const c=create(body);const {order}=(await c.response).json();
  await submit(order.number,c.token);
  const toAdmin=sent.find(m=>m.to.includes('admin@example.test')&&/Bukti bayar/.test(m.subject))!;
  const toBuyer=sent.find(m=>m.to.includes('pembeli@example.test'))!;
  for(const mail of [toAdmin,toBuyer]){
    assert.ok(mail.html?.startsWith('<!doctype html>'),'html body present');
    assert.ok(mail.html!.includes(order.number)&&mail.text.includes(order.number));
    assert.ok(!mail.html!.includes(c.token)&&!mail.text.includes(c.token),'checkout token never emailed');
    assert.ok(mail.html!.includes('O&#39;Brien')||!mail.html!.includes('Siti'),'apostrophe is escaped');
  }
  assert.match(toAdmin.html!,/href="https:\/\/dev-dashboard\.lunikastudio\.com\/pesanan\/LN/);
  assert.match(toBuyer.html!,/href="https:\/\/dev\.lunikastudio\.com\/pesanan\/LN[0-9]+#[a-f0-9]{64}"/);
  assert.ok(!/#[a-f0-9]{64}/.test(toAdmin.html!),'admin emails never carry a buyer token');
});

test('admin can mint a customer order link; it works from any device and leaves the buyer token valid',async()=>{
  const c=create();const {order}=(await c.response).json();
  const noAuth=await app.inject({method:'POST',url:`/v1/admin/orders/${order.number}/access-link`,remoteAddress:ip()});
  assert.equal(noAuth.statusCode,401);
  const res=await app.inject({method:'POST',url:`/v1/admin/orders/${order.number}/access-link`,headers:{authorization:'Bearer admin'},remoteAddress:ip()});
  assert.equal(res.statusCode,200);
  const match=/\/pesanan\/(LN\d+)#([a-f0-9]{64})$/.exec(res.json().url);
  assert.ok(match&&match[1]===order.number);
  assert.equal((await read(order.number,match![2])).statusCode,200);
  assert.equal((await read(order.number,c.token)).statusCode,200,'the original buyer token still works');
  const other=create();await other.response;
  assert.equal((await read((await app.inject({url:'/v1/admin/orders',headers:{authorization:'Bearer admin'},remoteAddress:ip()})).json().orders[0].number,match![2])).statusCode,404,'a link token only opens its own order');
  assert.equal((await app.inject({method:'POST',url:'/v1/admin/orders/LN000000000000/access-link',headers:{authorization:'Bearer admin'},remoteAddress:ip()})).statusCode,404);
});
test('email builders escape markup in every buyer-controlled field',()=>{
  const links={store:'https://s.example',dashboard:'https://d.example',logo:'https://s.example/logo.png'};
  const evil={number:'LN1',status:'awaiting_payment',customerName:'<img src=x onerror=alert(1)>',email:'a@b.co',total:1000,uniqueCode:5,courier:'jne',service:'REG',trackingNumber:'"><script>x</script>',
    items:[{id:'1',productSlug:'x',name:'<b>x</b>',summary:'<script>alert(1)</script>',options:[{label:'<i>Warna</i>',value:'"><u>x</u>',color:'red" onload="x'}],customization:null,unitPrice:1,quantity:1,image:'https://x.example/a.png"><script>y</script>'}]} as never;
  for(const mail of [adminMail('created',evil,links),adminMail('proof',evil,links),buyerMail('proof',evil,links),buyerMail('shipped',evil,links),buyerMail('cancelled',evil,links)]){
    assert.ok(!/<script|<img src=x|<b>x|<i>Warna|<u>x|onload="x/.test(mail.html!),mail.subject);
  }
});

const dataUrl=(type:string,bytes:Buffer)=>`data:image/${type};base64,${bytes.toString('base64')}`;
const PNG=Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),randomBytes(64)]);
const withPreview=(preview?:string)=>{const body=input();(body.items[0] as {previewImage?:string}).previewImage=preview;body.address.email=`${randomUUID()}@example.test`;body.address.whatsapp=`0814${String(Math.floor(Math.random()*1e8)).padStart(8,'0')}`;return body;};
test('a real design snapshot is stored publicly and becomes the item image',async()=>{
  uploads.length=0;
  const r=await create(withPreview(dataUrl('png',PNG))).response;assert.equal(r.statusCode,201,r.body);
  assert.equal(uploads.length,1);assert.equal(uploads[0].bucket,'order-previews');assert.equal(uploads[0].type,'image/png');assert.match(uploads[0].path,/^\d{4}-\d{2}\/[0-9a-f-]{36}\.png$/);
  assert.match(r.json().order.items[0].image,/^https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/order-previews\/\d{4}-\d{2}\/[0-9a-f-]{36}\.png$/);
});
test('snapshots that are not real images, or whose storage fails, never block the order',async()=>{
  uploads.length=0;
  const fake=await create(withPreview(dataUrl('png',Buffer.from('<svg onload=alert(1)>bukan gambar')))).response;
  assert.equal(fake.statusCode,201);assert.equal(uploads.length,0,'content that is not a PNG is not stored');
  const mismatch=await create(withPreview(dataUrl('webp',PNG))).response;
  assert.equal(mismatch.statusCode,201);assert.equal(uploads.length,0,'declared type must match the real bytes');
  uploadFails=true;
  try{const r=await create(withPreview(dataUrl('png',PNG))).response;assert.equal(r.statusCode,201,r.body);assert.equal(r.json().order.items[0].image,null);}finally{uploadFails=false;}
});
test('snapshots must be image data URLs of limited size',async()=>{
  for(const bad of ['https://evil.example/x.png','data:image/svg+xml;base64,PHN2Zz4=','data:text/html;base64,PGgxPg==',dataUrl('png',Buffer.alloc(180_000,1))]){
    assert.equal((await create(withPreview(bad)).response).statusCode,400,bad.slice(0,40));
  }
});

test('dashboard overview requires verified admin membership and restricts periods', async () => {
  assert.equal((await app.inject({ url: '/v1/admin/dashboard' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/v1/admin/dashboard', headers: { authorization: 'Bearer invalid' } })).statusCode, 401);
  await pg.query('delete from public.admin_users where user_id = $1', [adminId]);
  try {
    assert.equal((await app.inject({ url: '/v1/admin/dashboard', headers: { authorization: 'Bearer admin' } })).statusCode, 403);
  } finally {
    await pg.query("insert into public.admin_users(user_id,role) values ($1,'owner')", [adminId]);
  }
  assert.equal((await app.inject({ url: '/v1/admin/dashboard?days=8', headers: { authorization: 'Bearer admin' } })).statusCode, 400);
});
test('dashboard zero-fills WIB days and handles an empty store', async () => {
  for (const days of [7, 30]) {
    const response = await app.inject({ url: `/v1/admin/dashboard?days=${days}`, headers: { authorization: 'Bearer admin' } });
    assert.equal(response.statusCode, 200, response.body);
    const data = response.json();
    assert.equal(data.daily.length, days);
    assert.deepEqual(data.summary, { orders: 0, revenue: 0, paidOrders: 0 });
    assert.deepEqual(data.recentOrders, []);
    assert.ok(data.daily.every((day: { orders: number; revenue: number }) => day.orders === 0 && day.revenue === 0));
    const { rows } = await pg.query<{ day: string }>("select to_char(now() at time zone 'Asia/Jakarta', 'YYYY-MM-DD') as day");
    assert.equal(data.daily.at(-1).date, rows[0].day);
  }
});
test('dashboard separates confirmed merchandise revenue, all-time queue and expired payments', async () => {
  const first = create();
  const { order } = (await first.response).json();
  assert.equal((await transition(order.number, { status: 'in_production' })).statusCode, 200);
  await pg.query("update public.orders set created_at = ((now() at time zone 'Asia/Jakarta')::date - 7)::timestamp at time zone 'Asia/Jakarta' where order_number = $1", [order.number]);
  const second = create();
  const pending = (await second.response).json().order;
  await pg.query("update public.orders set expires_at = now() - interval '1 second' where order_number = $1", [pending.number]);
  const overview = await app.inject({ url: '/v1/admin/dashboard?days=7', headers: { authorization: 'Bearer admin' } });
  assert.equal(overview.statusCode, 200, overview.body);
  const data = overview.json();
  assert.deepEqual(data.summary, { orders: 1, revenue: order.subtotal, paidOrders: 1 });
  assert.equal(data.queue.in_production, 1);
  assert.equal(data.queue.awaiting_payment, 0);
  assert.equal(data.daily.at(-1).revenue, order.subtotal);
  assert.equal(data.recentOrders[0].status, 'expired');
  assert.equal('email' in data.recentOrders[0], false);
  const { rows } = await pg.query<{ status: string }>('select status from public.orders where order_number = $1', [pending.number]);
  assert.equal(rows[0].status, 'awaiting_payment');
  await transition(order.number, { status: 'cancelled', note: 'Uji pembatalan' });
  const cancelled = (await app.inject({ url: '/v1/admin/dashboard', headers: { authorization: 'Bearer admin' } })).json();
  assert.equal(cancelled.summary.revenue, 0);
  assert.equal(cancelled.summary.paidOrders, 0);
  assert.equal(cancelled.queue.in_production, 0);
});
const SECRET = 'cron-secret-for-tests-0123456789';
const jobsApp = async () => buildApp(readConfig({NODE_ENV:'test',SHIPPING_ORIGIN_ID:'17',SUPABASE_URL:'https://example.supabase.co',CRON_SECRET:SECRET}), {database,auth,shipping,storage,mailer,captcha,logger:false});
const job = (target: Awaited<ReturnType<typeof buildApp>>, name: string, secret?: string) => target.inject({method:'POST',url:`/v1/internal/jobs/${name}`,headers:secret?{authorization:`Bearer ${secret}`}:{},remoteAddress:ip()});
test('scheduled jobs are disabled without a secret and refuse wrong or missing secrets',async()=>{
  assert.equal((await job(app,'maintenance',SECRET)).statusCode,503);
  const jobs=await jobsApp();
  try {
    for (const name of ['maintenance','daily-recap']) {
      assert.equal((await job(jobs,name)).statusCode,401);
      assert.equal((await job(jobs,name,'wrong-secret-wrong-secret-0000')).statusCode,401);
    }
  } finally { await jobs.close(); }
});
test('maintenance job expires overdue orders and purges old rate limit counters',async()=>{
  const {order}=(await create().response).json();
  await pg.query("update public.orders set expires_at = now() - interval '1 minute' where order_number = $1",[order.number]);
  await pg.query("insert into public.rate_limits(key,window_start,count) values ('old', now() - interval '4 days', 1), ('fresh', now(), 1)");
  const jobs=await jobsApp();
  try {
    const response=await job(jobs,'maintenance',SECRET);
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json(),{ok:true,purgedRateLimits:1,purgedSharedDesigns:0});
  } finally { await jobs.close(); }
  assert.equal((await pg.query<{status:string}>('select status from public.orders where order_number = $1',[order.number])).rows[0].status,'expired');
  assert.deepEqual((await pg.query<{key:string}>("select key from public.rate_limits where key in ('old','fresh')")).rows.map(row=>row.key),['fresh']);
});
test('daily recap emails admins yesterday totals without buyer data and reports mail failure',async()=>{
  const {order}=(await create().response).json();
  assert.equal((await transition(order.number,{status:'in_production'})).statusCode,200);
  await pg.query("update public.orders set created_at = ((now() at time zone 'Asia/Jakarta')::date - 1)::timestamp at time zone 'Asia/Jakarta' + interval '10 hours', paid_at = ((now() at time zone 'Asia/Jakarta')::date - 1)::timestamp at time zone 'Asia/Jakarta' + interval '11 hours' where order_number = $1",[order.number]);
  const jobs=await jobsApp();
  try {
    sent.length=0;
    const response=await job(jobs,'daily-recap',SECRET);
    assert.equal(response.statusCode,200,response.body);
    assert.deepEqual(response.json(),{ok:true,sent:true,recipients:1});
    assert.equal(sent.length,1);
    assert.deepEqual(sent[0].to,['admin@example.test']);
    assert.match(sent[0].subject,/^Rekap harian Lunika, \d{2}-\d{2}-\d{4}$/);
    assert.ok(sent[0].text.includes('Pesanan baru: 1'));
    assert.ok(sent[0].text.includes('Pesanan dibayar: 1'));
    assert.ok(sent[0].text.includes(`Omzet barang: Rp ${new Intl.NumberFormat('id-ID').format(order.subtotal)}`));
    assert.ok(sent[0].text.includes('Sedang dikerjakan: 1'));
    assert.ok(!sent[0].text.includes('Local test') && !(sent[0].html ?? '').includes('Local test'));
    mailFails=true;
    const failed=await job(jobs,'daily-recap',SECRET);
    assert.equal(failed.statusCode,502);
    assert.equal(failed.json().error.code,'MAIL_FAILED');
  } finally { mailFails=false; await jobs.close(); }
});
const settings = (body: unknown) => app.inject({method:'PATCH',url:'/v1/admin/checkout-settings',headers:{authorization:'Bearer admin'},payload:body as object,remoteAddress:ip()});
test('shop settings default to the current behaviour, update partially and reject invalid values',async()=>{
  const read = async () => (await app.inject({url:'/v1/admin/checkout-settings',headers:{authorization:'Bearer admin'}})).json();
  assert.deepEqual(await read(),{enabled:true,maintenance:false,paymentWindowMinutes:60,uniqueCodeMax:99});
  assert.deepEqual((await app.inject({url:'/v1/checkout-settings'})).json(),{enabled:true,maintenance:false,paymentMethod:'qris',paymentWindowSeconds:3600,uniqueCodeMax:99});
  assert.deepEqual((await settings({maintenance:true})).json(),{enabled:true,maintenance:true,paymentWindowMinutes:60,uniqueCodeMax:99});
  assert.deepEqual((await settings({paymentWindowMinutes:30,uniqueCodeMax:999})).json(),{enabled:true,maintenance:true,paymentWindowMinutes:30,uniqueCodeMax:999});
  const publicSettings=(await app.inject({url:'/v1/checkout-settings'})).json();
  assert.equal(publicSettings.paymentWindowSeconds,1800);assert.equal(publicSettings.uniqueCodeMax,999);assert.equal(publicSettings.maintenance,true);
  for (const bad of [{},{paymentWindowMinutes:14},{paymentWindowMinutes:1441},{paymentWindowMinutes:30.5},{uniqueCodeMax:500},{maintenance:'ya'},{unknown:true}]) assert.equal((await settings(bad)).statusCode,400,JSON.stringify(bad));
  assert.equal((await app.inject({method:'PATCH',url:'/v1/admin/checkout-settings',payload:{maintenance:false}})).statusCode,401);
  assert.equal((await read()).maintenance,true);
  await pg.exec('update public.shop_settings set maintenance_mode = false, payment_window_minutes = 60, unique_code_max = 99');
});
test('new orders use the configured payment window and unique code range',async()=>{
  const place = async (index: number) => {
    const body = input(); body.address.email = `buyer${index}@example.test`; body.address.whatsapp = `08123456${String(index).padStart(4,'0')}`;
    const response = await create(body).response; assert.equal(response.statusCode,201,response.body); return response.json().order;
  };
  assert.equal((await settings({paymentWindowMinutes:30,uniqueCodeMax:99})).statusCode,200);
  const narrow=await place(1);
  assert.ok(Math.abs(Date.parse(narrow.expiresAt)-Date.parse(narrow.createdAt)-1800000)<1000);
  assert.ok(narrow.uniqueCode>=1&&narrow.uniqueCode<=99);
  assert.equal((await settings({paymentWindowMinutes:120,uniqueCodeMax:999})).statusCode,200);
  const codes: number[] = [];
  for (let index = 2; index < 10; index++) {
    const order = await place(index); codes.push(order.uniqueCode);
    assert.ok(Math.abs(Date.parse(order.expiresAt)-Date.parse(order.createdAt)-7200000)<1000);
    assert.equal(order.total,26000+order.uniqueCode);
  }
  assert.ok(codes.every(code=>code>=1&&code<=999));
  assert.ok(codes.some(code=>code>99),`expected a code above 99 in ${codes.join(',')}`);
  assert.equal((await read(narrow.number,'0'.repeat(64))).statusCode,404);
  const { rows } = await pg.query<{ expires_at: Date; created_at: Date }>('select expires_at, created_at from public.orders where order_number = $1',[narrow.number]);
  assert.ok(Math.abs(rows[0].expires_at.getTime()-rows[0].created_at.getTime()-1800000)<1000);
  await pg.exec('update public.shop_settings set payment_window_minutes = 60, unique_code_max = 99');
});

const SHARE_PNG = `data:image/png;base64,${Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]),Buffer.alloc(40,1)]).toString('base64')}`;
const share = (payload: object, remoteAddress = ip()) => app.inject({method:'POST',url:'/v1/shared-designs',payload,remoteAddress});
test('shared designs store a design with its image and are read back by short id',async()=>{
  const before=uploads.length;
  const created=await share({productSlug:'name-keychain',design:{t:'Budi',f:'anton',z:'37x20x4'},image:SHARE_PNG});
  assert.equal(created.statusCode,200,created.body);
  const {id,imageUrl}=created.json();
  assert.match(id,/^[A-Za-z0-9]{8}$/);
  assert.equal(uploads.length,before+1);
  assert.equal(uploads[before].bucket,'share-previews');
  assert.match(imageUrl,/^https:\/\/example\.supabase\.co\/storage\/v1\/object\/public\/share-previews\/\d{4}-\d{2}\/.+\.png$/);
  const read=await app.inject({url:`/v1/shared-designs/${id}`,remoteAddress:ip()});
  assert.equal(read.statusCode,200);
  assert.deepEqual(read.json(),{id,productSlug:'name-keychain',design:{t:'Budi',f:'anton',z:'37x20x4'},imageUrl});
  assert.equal((await app.inject({url:'/v1/shared-designs/nope',remoteAddress:ip()})).statusCode,404);
  assert.equal((await app.inject({url:'/v1/shared-designs/AAAAAAAA',remoteAddress:ip()})).statusCode,404);
});
test('shared designs reject unknown products, unknown keys and fake images without failing the link',async()=>{
  assert.equal((await share({productSlug:'tidak-ada',design:{t:'Budi'}})).statusCode,404);
  assert.equal((await share({productSlug:'name-keychain',design:{t:'Budi',x:'1'}})).statusCode,400);
  assert.equal((await share({productSlug:'name-keychain',design:{t:'<b>'}})).statusCode,400);
  assert.equal((await share({productSlug:'name-keychain',design:{f:'anton'}})).statusCode,400);
  const before=uploads.length;
  const fake=await share({productSlug:'name-keychain',design:{t:'Budi'},image:`data:image/png;base64,${Buffer.from('bukan gambar sama sekali').toString('base64')}`});
  assert.equal(fake.statusCode,200);
  assert.equal(fake.json().imageUrl,null);
  uploadFails=true;
  try { assert.equal((await share({productSlug:'name-keychain',design:{t:'Budi'},image:SHARE_PNG})).json().imageUrl,null); } finally { uploadFails=false; }
  assert.equal(uploads.length,before);
});
test('shared designs are limited per client and cleaned up after 30 days by the maintenance job',async()=>{
  const client=ip();
  let last=0;
  for (let i=0;i<41;i+=1) last=(await share({productSlug:'name-keychain',design:{t:'Budi'}},client)).statusCode;
  assert.equal(last,429);
  const {id}=(await share({productSlug:'name-keychain',design:{t:'Lama'},image:SHARE_PNG})).json();
  const path=(await pg.query<{image_path:string}>('select image_path from public.shared_designs where id = $1',[id])).rows[0].image_path;
  files.set(path,100);
  await pg.query("update public.shared_designs set created_at = now() - interval '31 days' where id = $1",[id]);
  const jobs=await jobsApp();
  try {
    const response=await job(jobs,'maintenance',SECRET);
    assert.equal(response.statusCode,200,response.body);
    assert.equal(response.json().purgedSharedDesigns,1);
  } finally { await jobs.close(); }
  assert.equal((await pg.query('select 1 from public.shared_designs where id = $1',[id])).rows.length,0);
  assert.equal(files.has(path),false);
});

test('character keychain orders are priced on the server, keep the character and its colors, and need the matching product',async()=>{
  await pg.query(`insert into public.products(name,slug,price,weight_gram,active,has_customization,customization) values ('Character','character-keychain',20000,100,true,true,'{"pricePerExtraCharacter":5000}')`);
  const customization={kind:'character',text:'LUNIKA',characterKey:'kucing',characterLabel:'Kucing',colors:{house:'#1fb5c4',keycap:'#ffe3c2',letter:'#f2994a'}};
  const body=input();body.items=[{slug:'character-keychain',quantity:1,customization}] as never;body.expectedTotal=55000;
  const response=await create(body).response;assert.equal(response.statusCode,201,response.body);
  const {order}=response.json();
  assert.equal(order.subtotal,45000,'20.000 + 5 extra characters x 5.000, computed by the server');
  const item=order.items[0];
  assert.equal(item.summary,'Teks: LUNIKA');
  assert.deepEqual(item.options.map((option:{label:string;value:string})=>[option.label,option.value]),[['Karakter','Kucing'],['Warna rumah','#1fb5c4'],['Warna keycap','#ffe3c2'],['Warna huruf','#f2994a']]);
  assert.equal(item.customization.characterKey,'kucing');

  const wrongProduct=input();wrongProduct.items=[{slug:'name-keychain',quantity:1,customization}] as never;
  assert.equal((await create(wrongProduct).response).statusCode,422,'a character design cannot be ordered on another product');
  for(const bad of [{...customization,text:'ABCDEFGH'},{...customization,characterKey:'Kucing!'},{...customization,colors:{...customization.colors,house:'red'}},{...customization,colors:{...customization.colors,extra:'#000000'}},{...customization,characterLabel:'<b>'}]){
    const bodyBad=input();bodyBad.items=[{slug:'character-keychain',quantity:1,customization:bad}] as never;
    assert.equal((await create(bodyBad).response).statusCode,400,JSON.stringify(bad));
  }
});
