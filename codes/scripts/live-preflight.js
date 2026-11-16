import 'dotenv/config';
import { checkTestnet } from '../server/chain.js';

const result = await checkTestnet();
console.log(JSON.stringify(result, null, 2));
if (!result.ready) process.exitCode = 1;
