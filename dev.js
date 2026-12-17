// Server lokal untuk development: npm run dev  ->  http://localhost:3000
// (Di Vercel file ini TIDAK dipakai; yang dipakai api/index.js)
require('dotenv').config();
const app = require('./src/app');
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('SIPOND dev server: http://localhost:' + PORT));
