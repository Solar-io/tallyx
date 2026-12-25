// Worker thread for the single-use race test. Loads the REAL store module by path (Node strips the
// types), opens its own SQLite connection and submits one code several times once the gate opens.
import { parentPort, workerData } from 'node:worker_threads';

const { storeUrl, dbPath, secret, email, code, attempts, now, gate } = workerData;
const { openStore, checkCode } = await import(storeUrl);

const db = openStore(dbPath);
parentPort.postMessage('ready');
Atomics.wait(new Int32Array(gate), 0, 0); // block until the main thread flips the gate

const results = [];
for (let i = 0; i < attempts; i++) results.push(checkCode(db, secret, email, code, now));
db.close();
parentPort.postMessage({ results });
