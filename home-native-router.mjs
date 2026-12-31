/** Project Manager owner native router binding. No open-local or peer fallback. */
import path from 'node:path';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {createPmHomeRouter} from './home-router.mjs';
import {readGlobalHome} from './home-reader.mjs';
const root=process.env.TR_PACKAGE_ROOT;
if(!root||!path.isAbsolute(root))throw Error('Native Present host required');
const {Router}=createRequire(path.join(root,'package.json'))('express');
const {requireAuthenticated}=await import(pathToFileURL(path.join(root,'src/server/auth.mjs')).href);
export default createPmHomeRouter({Router,requireAuth:requireAuthenticated,readHome:readGlobalHome});
