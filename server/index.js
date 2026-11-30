import nodemailer from 'nodemailer';
import { createApp } from './app.js';
import { makePools } from './db.js';
const env=process.env;
const pools=makePools(env);
const mailer=env.SMTP_HOST?nodemailer.createTransport({
  host:env.SMTP_HOST,port:Number(env.SMTP_PORT||587),secure:env.SMTP_PORT==='465',
  auth:env.SMTP_USER?{user:env.SMTP_USER,pass:env.SMTP_PASSWORD}:undefined,
}):null;
const app=createApp({pools,env,mailer});
const server=app.listen(Number(env.PORT||3001),env.HOST||'127.0.0.1',()=>console.log('Local API ready'));
async function stop(){server.close(async()=>{await Promise.all([pools.api.end(),pools.auth.end()]);process.exit(0);});}
process.on('SIGTERM',stop);process.on('SIGINT',stop);
