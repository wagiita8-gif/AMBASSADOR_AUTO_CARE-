"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createAuthMailer } = require("../lib/auth-mailer");
test("requires SMTP configuration", async () => {
 const mailer=createAuthMailer({env:{},createTransport:()=>({sendMail:async()=>{}})});
 await assert.rejects(()=>mailer.send({to:"x@example.com",subject:"x"}),/not configured/);
});
test("requires HTTPS public app URL", () => {
 const mailer=createAuthMailer({env:{PUBLIC_APP_URL:"http://example.com"},createTransport:()=>({sendMail:async()=>{}})});
 assert.throws(()=>mailer.publicAppUrl(),/HTTPS/);
});
test("sends using configured SMTP settings", async () => {
 let config, message;
 const mailer=createAuthMailer({env:{SMTP_HOST:"smtp.example.com",SMTP_PORT:"587",SMTP_USER:"u",SMTP_PASS:"p",SMTP_FROM:"POS <pos@example.com>",PUBLIC_APP_URL:"https://pos.example.com"},
 createTransport:c=>(config=c,{sendMail:async m=>{message=m;}})});
 await mailer.send({to:"owner@example.com",subject:"Verify",text:"link"});
 assert.equal(config.host,"smtp.example.com"); assert.equal(config.secure,false); assert.equal(message.to,"owner@example.com");
 assert.equal(mailer.publicAppUrl(),"https://pos.example.com");
});
