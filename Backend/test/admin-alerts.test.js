/** An alert for 'GLOBAL' reaches every active admin, and does not stop the other people in the list. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const { startApp, stopApp } = await import('./helpers/app.js');
let db; let send;
before(async () => {
    db = await startApp();
    ({ sendNotificationToOwners: send } = await import('../src/core/notifications/firebase.service.js'));
});
after(stopApp);

test('GLOBAL is every active admin, each once; other targets still get theirs', async () => {
    const [a, b, off, user] = Array.from({ length: 4 }, () => new mongoose.Types.ObjectId());
    await db.collection('admins').deleteMany({});
    await db.collection('admins').insertMany([[a, true], [b, true], [off, false]].map(([_id, isActive], i) => ({ _id, email: `a${i}@example.com`, role: 'ADMIN', isActive })));
    const seen = [];
    const Admin = mongoose.model('Admin'); const realById = Admin.findById;
    Admin.findById = function byId(id, ...rest) { seen.push(String(id)); return realById.call(this, id, ...rest); };
    try {
        const out = await send([{ ownerType: 'ADMIN', ownerId: 'GLOBAL' }, { ownerType: 'ADMIN', ownerId: String(a) }, { ownerType: 'USER', ownerId: String(user) }], { title: 'T', body: 'B' });
        assert.equal(out.length, 3);
        assert.deepEqual(seen.sort(), [String(a), String(b)].sort());
    } finally { Admin.findById = realById; }
});
