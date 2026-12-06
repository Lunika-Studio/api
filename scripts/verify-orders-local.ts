import Fastify from 'fastify';
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {buildApp} from '../src/build-app.js';
import {readConfig} from '../src/config.js';
import type {Database} from '../src/database.js';
const pg=new PGlite();
await pg.exec('create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,last_sign_in_at timestamptz); create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);');
const dir=new URL('../supabase/migrations/',import.meta.url);
for(const file of (await readdir(dir)).filter(f=>f.endsWith('.sql')).sort()) await pg.exec(await readFile(new URL(file,dir),'utf8'));
const adminId='11111111-1111-4111-8111-111111111111';
await pg.query("insert into auth.users(id,email) values ($1,'local-test@example.test')",[adminId]);
await pg.query("insert into public.admin_users(user_id,role) values ($1,'owner')",[adminId]);
await pg.exec(`update public.shop_settings set checkout_enabled=true;
 insert into public.products(name,slug,price,weight_gram,active,has_customization,customization) values
 ('Name Keychain (uji lokal)','name-keychain',7000,100,true,true,'{"pricePerExtraCharacter":500}'),
 ('Clicker Keychain (uji lokal)','clicker-keychain',20000,150,true,true,'{"pricePerExtraCharacter":5000}');`);
const destination={id:501,label:'GAMBIR, JAKARTA PUSAT, DKI JAKARTA, 10110',province:'DKI JAKARTA',city:'JAKARTA PUSAT',district:'GAMBIR',subdistrict:'GAMBIR',zipCode:'10110'};
const user={id:adminId,aud:'authenticated',role:'authenticated',email:'local-test@example.test',email_confirmed_at:new Date().toISOString(),app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:new Date().toISOString()};
const jwt=[Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url'),Buffer.from(JSON.stringify({sub:adminId,aud:'authenticated',role:'authenticated',email:user.email,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+3600})).toString('base64url'),'local-test-signature'].join('.');
const database:Database={query:(sql,params)=>pg.query(sql,params),transaction:work=>pg.transaction(tx=>work({query:(sql,params)=>tx.query(sql,params)}))};
const app=await buildApp(readConfig({NODE_ENV:'test',SUPABASE_URL:'http://127.0.0.1:4100',CORS_ORIGINS:'http://localhost:3001,http://localhost:5175',SHIPPING_ORIGIN_ID:'17'}),{
 factory:Fastify,logger:false,database,
 auth:{async verifyToken(token){return token===jwt?{id:adminId,email:user.email}:null},async inviteByEmail(){throw new Error('unused')},async deleteUser(){}},
 shipping:{async searchDestinations(){return [destination]},async calculate(){return [{courierCode:'jne',courierName:'JNE',service:'REG',description:'Reguler uji lokal',price:10000,etd:'1-2 day'},{courierCode:'jnt',courierName:'J&T',service:'EZ',description:'Reguler uji lokal',price:9000,etd:'2-3 day'}]}},
});
app.post('/auth/v1/token',async(request,reply)=>{
 const body=request.body as {email?:string;password?:string};
 if(body.email!=='local-test@example.test'||body.password!=='local-only-password')return reply.code(400).send({error:'invalid_grant',error_description:'Local fixture only'});
 return {access_token:jwt,token_type:'bearer',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,refresh_token:'local-test-refresh',user};
});
app.get('/auth/v1/user',async()=>user);
app.post('/auth/v1/logout',async(_request,reply)=>reply.code(204).send());
app.addHook('onSend',async(request,reply)=>{if(request.url.startsWith('/auth/'))reply.header('Access-Control-Allow-Headers','Content-Type,Authorization,apikey,X-Client-Info,X-Supabase-Api-Version')});
app.post('/__test/expire',async()=>{await pg.exec("update public.orders set expires_at=clock_timestamp()-interval '1 second' where status='awaiting_payment'");return {ok:true}});
for(const signal of ['SIGINT','SIGTERM'] as const)process.once(signal,async()=>{await app.close();await pg.close();process.exit(0)});
await app.listen({port:4100,host:'127.0.0.1'});
console.log('Isolated order fixture ready on 4100. No live database, shipping provider, or payments.');
