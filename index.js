// Entrypoint untuk Vercel (mode Express zero-config).
// File statis di folder public/ dilayani CDN Vercel; semua selain itu masuk ke app ini.
const express = require('express');
const sipond = require('./src/app');

const app = express();
app.use(sipond);

module.exports = app;
