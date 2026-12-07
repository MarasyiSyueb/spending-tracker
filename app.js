const express = require('express');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Lapisan penyimpanan ----------
// DB_HOST di-set -> MySQL (Amazon RDS). Kalau tidak -> memori (uji lokal).
let store;

async function initStore() {
  if (process.env.DB_HOST) {
    const mysql = require('mysql2/promise');
    const pool = mysql.createPool({
      host: process.env.DB_HOST,
      port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      waitForConnections: true,
      connectionLimit: 10,
      dateStrings: true,
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS expenses (
        id INT AUTO_INCREMENT PRIMARY KEY,
        amount DECIMAL(15,2) NOT NULL,
        category VARCHAR(50) NOT NULL,
        description VARCHAR(255),
        spent_on DATE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await pool.query(`
      CREATE TABLE IF NOT EXISTS budgets (
        month CHAR(7) PRIMARY KEY,
        amount DECIMAL(15,2) NOT NULL
      )
    `);

    store = {
      async list() {
        const [rows] = await pool.query('SELECT * FROM expenses ORDER BY spent_on DESC, id DESC');
        return rows;
      },
      async add(e) {
        const [r] = await pool.query(
          'INSERT INTO expenses (amount, category, description, spent_on) VALUES (?, ?, ?, ?)',
          [e.amount, e.category, e.description, e.spentOn]
        );
        return { id: r.insertId, ...e };
      },
      async remove(id) {
        await pool.query('DELETE FROM expenses WHERE id = ?', [id]);
      },
      async getBudget(month) {
        const [rows] = await pool.query('SELECT amount FROM budgets WHERE month = ?', [month]);
        return rows.length ? Number(rows[0].amount) : 0;
      },
      async setBudget(month, amount) {
        await pool.query(
          'INSERT INTO budgets (month, amount) VALUES (?, ?) ON DUPLICATE KEY UPDATE amount = ?',
          [month, amount, amount]
        );
      },
    };
    console.log('[store] Memakai MySQL (RDS) di', process.env.DB_HOST);
  } else {
    let seq = 1;
    const mem = [];
    const budgets = {};
    store = {
      async list() {
        return [...mem].sort((a, b) => (a.spent_on < b.spent_on ? 1 : -1));
      },
      async add(e) {
        const row = { id: seq++, amount: e.amount, category: e.category, description: e.description, spent_on: e.spentOn };
        mem.push(row);
        return row;
      },
      async remove(id) {
        const i = mem.findIndex((x) => x.id === Number(id));
        if (i >= 0) mem.splice(i, 1);
      },
      async getBudget(month) {
        return budgets[month] || 0;
      },
      async setBudget(month, amount) {
        budgets[month] = amount;
      },
    };
    console.warn('[store] DB_HOST belum di-set -> memakai memori (data hilang saat restart).');
  }
}

// ---------- Routes: pengeluaran ----------
app.get('/api/expenses', async (req, res) => {
  try { res.json(await store.list()); }
  catch (err) { console.error(err); res.status(500).json({ error: 'Gagal mengambil data' }); }
});

app.post('/api/expenses', async (req, res) => {
  const { amount, category, description, spentOn } = req.body;
  if (!amount || !category || !spentOn) {
    return res.status(400).json({ error: 'amount, category, dan spentOn wajib diisi' });
  }
  try {
    const saved = await store.add({ amount: Number(amount), category, description: description || '', spentOn });
    res.status(201).json(saved);
  } catch (err) { console.error(err); res.status(500).json({ error: 'Gagal menyimpan data' }); }
});

app.delete('/api/expenses/:id', async (req, res) => {
  try { await store.remove(req.params.id); res.json({ ok: true }); }
  catch (err) { console.error(err); res.status(500).json({ error: 'Gagal menghapus data' }); }
});

// ---------- Routes: budget bulanan (format bulan 'YYYY-MM') ----------
app.get('/api/budget', async (req, res) => {
  const month = req.query.month || new Date().toISOString().slice(0, 7);
  try { res.json({ month, amount: await store.getBudget(month) }); }
  catch (err) { console.error(err); res.status(500).json({ error: 'Gagal mengambil budget' }); }
});

app.post('/api/budget', async (req, res) => {
  const { month, amount } = req.body;
  if (!month || amount == null) {
    return res.status(400).json({ error: 'month dan amount wajib diisi' });
  }
  try { await store.setBudget(month, Number(amount)); res.json({ month, amount: Number(amount) }); }
  catch (err) { console.error(err); res.status(500).json({ error: 'Gagal menyimpan budget' }); }
});

// ---------- Ringkasan & health ----------
app.get('/api/summary', async (req, res) => {
  try {
    const rows = await store.list();
    const total = rows.reduce((s, r) => s + Number(r.amount), 0);
    const byCategory = {};
    rows.forEach((r) => { byCategory[r.category] = (byCategory[r.category] || 0) + Number(r.amount); });
    res.json({ total, byCategory });
  } catch (err) { console.error(err); res.status(500).json({ error: 'Gagal menghitung ringkasan' }); }
});

app.get('/health', (req, res) => res.status(200).json({ status: 'ok' }));

initStore()
  .then(() => app.listen(PORT, () => console.log('Server berjalan di http://localhost:' + PORT)))
  .catch((err) => { console.error('Gagal inisialisasi store:', err); process.exit(1); });