import assert from "node:assert/strict";
import {test} from "node:test";
import {isLocalSshTarget, transportFor, LocalTransport, SshTransport, GateTransport} from "../src/core/transport.ts";

const own={platform:"win32",username:"Operator",addresses:["192.0.2.10"]};
const base={secretsDir:"C:\\Users\\Operator\\HELM\\production\\secrets",scopes:[],account:{vaultLabel:"fixture"},host:{ssh:"operator@192.0.2.10",keyFile:"missing-fixture",os:"windows"}};
const withHost=over=>({...base,host:{...base.host,...over}});

test("verified co-resident Windows account and address uses local transport",()=>assert.equal(isLocalSshTarget(base,own),true));
test("different user and different address keep SSH",()=>{
 assert.equal(isLocalSshTarget(withHost({ssh:"another@192.0.2.10"}),own),false);
 assert.equal(isLocalSshTarget(withHost({ssh:"operator@192.0.2.11"}),own),false);
});
test("gate, custom port and DNS alias must not be reinterpreted",()=>{
 for(const over of [{transport:"gate"},{port:2222},{ssh:"operator@some-host"}])assert.equal(isLocalSshTarget(withHost(over),own),false);
});
test("remote paths and platform mismatch must stay remote",()=>{
 for(const secretsDir of ["%LOCALAPPDATA%\\HELM","\\\\server\\share","relative\\secrets"])assert.equal(isLocalSshTarget({...base,secretsDir},own),false);
 assert.equal(isLocalSshTarget(withHost({os:"posix"}),own),false);
});
test("POSIX case and path checks are exact",()=>{
 const posix={platform:"linux",username:"operator",addresses:["192.0.2.10"]};
 const d={...withHost({os:"posix"}),secretsDir:"/var/lib/helm/secrets"};
 assert.equal(isLocalSshTarget(d,posix),true);
 assert.equal(isLocalSshTarget({...d,host:{...d.host,ssh:"Operator@192.0.2.10"}},posix),false);
 assert.equal(isLocalSshTarget({...d,secretsDir:"relative"},posix),false);
});
test("existing local, remote and gate modes remain unchanged",()=>{
 assert.ok(transportFor({...base,host:undefined}) instanceof LocalTransport);
 assert.ok(transportFor(withHost({ssh:"operator@invalid.example"})) instanceof SshTransport);
 assert.ok(transportFor({...withHost({transport:"gate"}),secretsDir:"/var/lib/fixture"}) instanceof GateTransport);
});
