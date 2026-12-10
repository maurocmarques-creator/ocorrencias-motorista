const BASES = {
  porto: {
    url:     'https://azportoex.brudam.com.br/api/v1',
    usuario: '80f260dcd0a7764a0e1b32e4c6595730',
    senha:   '74bd7c5a2b5c62de4e333264dd69e2a46f4b7f4e3ebfb4adf91ad56972622d63'
  },
  ptx: {
    url:     'https://ptxtransporte.brudam.com.br/api/v1',
    usuario: 'b45831041f9926f61af06e982cd70e63',
    senha:   '55f13643587f0f9762df795d7cd1f81ef13faec2f789abac62fb77f7a3df1537'
  },
  pex: {
    url:     'https://pexlogistica.brudam.com.br/api/v1',
    usuario: '19657d11bf9e3384271a8e455631ee4e',
    senha:   '7546b7457a2c0f2efb39524eb00fa5e858f3b4d8b03ecbf182687e8b4a93a5ba'
  }
};

async function login(base) {
  const r = await fetch(`${base.url}/acesso/auth/login`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ usuario: base.usuario, senha: base.senha })
  });
  const j = await r.json();
  if (!j.data?.access_key) throw new Error('Falha no login: ' + j.message);
  return j.data.access_key;
}

function agora() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function safePost(url, body, token) {
  const resp = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body:    JSON.stringify(body)
  });
  const text = await resp.text();
  let json;
  try { json = JSON.parse(text); }
  catch { json = { error: `HTTP ${resp.status}: resposta não-JSON do servidor` }; }
  // A Brudam devolve HTTP 200 mesmo quando o documento falha internamente (data[].status = 0)
  if (resp.ok && Array.isArray(json?.data)) {
    const bad = json.data.find(d => d && (d.status === 0 || d.status === '0'));
    if (bad) return { resp: { ok: false, status: 422 }, json: { error: bad.message || 'Falha ao registrar.', _inner: true, data: json.data } };
  }
  return { resp, json };
}

function validCnpj(d) {
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = n => { let sum = 0, pos = n - 7; for (let i = n; i >= 1; i--) { sum += d[n - i] * pos--; if (pos < 2) pos = 9; } const r = sum % 11; return r < 2 ? 0 : 11 - r; };
  return calc(12) === +d[12] && calc(13) === +d[13];
}
function validCpf(d) {
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const calc = n => { let sum = 0; for (let i = 0; i < n; i++) sum += d[i] * (n + 1 - i); const r = (sum * 10) % 11; return r === 10 ? 0 : r; };
  return calc(9) === +d[9] && calc(10) === +d[10];
}
const validDoc = d => validCnpj(d) || validCpf(d);
function cnpjFromRoot(root8, filial) {
  const arr = (root8 + filial).split('').map(Number);
  const dv = a => { const w = a.length === 12 ? [5,4,3,2,9,8,7,6,5,4,3,2] : [6,5,4,3,2,9,8,7,6,5,4,3,2]; const r = a.reduce((x, v, i) => x + v * w[i], 0) % 11; return r < 2 ? 0 : 11 - r; };
  arr.push(dv(arr)); arr.push(dv(arr)); return arr.join('');
}
const BASE_ROOTS = { porto: ['22725000'], ptx: ['66511556'], pex: ['65376553'] };

const sleep = ms => new Promise(r => setTimeout(r, ms));

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')    return res.status(405).json({ error: 'Método não permitido.' });

  const {
    base, minuta, cnpj, codigo, obs,
    data_evento, nome_recebedor, doc_recebedor, grau_parentesco,
    foto_base64, foto_nome
  } = req.body || {};

  const b = BASES[base];
  if (!b)      return res.status(400).json({ error: 'Base inválida.' });
  if (!minuta) return res.status(400).json({ error: 'Número da minuta obrigatório.' });
  if (!codigo) return res.status(400).json({ error: 'Código da ocorrência obrigatório.' });

  try {
    const token = await login(b);
    const apiUrl = `${b.url}/tracking/ocorrencias`;
    const withAuth = x => ({ auth: { usuario: b.usuario, senha: b.senha }, ...x });

    // Valida minuta
    const chk = await fetch(`${b.url}/tracking/ocorrencias/minuta?codigo=${minuta}`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const chkJson = await chk.json();
    const minutaData = chkJson.data ?? chkJson;
    const exists = Array.isArray(minutaData) ? minutaData.length > 0
                 : minutaData && Object.keys(minutaData).length > 0;
    if (!exists || chk.status === 404) {
      return res.status(404).json({ error: 'Minuta não pertence a esta base.' });
    }

    // Candidatos a CPF/CNPJ do cliente (destinatario primeiro)
    const cands = [];
    const add = v => { const d = String(v == null ? '' : v).replace(/\D/g, ''); if (validDoc(d) && !cands.includes(d)) cands.push(d); };
    add(cnpj);
    const walk = (o, pass, depth) => {
      if (!o || typeof o !== 'object' || depth > 5) return;
      for (const [k, v] of Object.entries(o)) {
        if (v && typeof v === 'object') walk(v, pass, depth + 1);
        else if (/cnpj|cpf/i.test(k) && (pass === 2 || /dest/i.test(k))) add(v);
      }
    };
    walk(minutaData, 1, 0);
    walk(minutaData, 2, 0);
    const nReais = cands.length;
    for (const rt of (BASE_ROOTS[base] || [])) { add(cnpjFromRoot(rt, '0001')); add(cnpjFromRoot(rt, '0002')); }

    const evento = { codigo: parseInt(codigo), data: data_evento || agora() };
    if (obs) evento.obs = obs;
    const eventoFull = { ...evento };
    if (nome_recebedor || doc_recebedor) {
      eventoFull.recebedor = { nome: nome_recebedor || '' };
      if (doc_recebedor)   eventoFull.recebedor.documento = doc_recebedor;
      if (grau_parentesco) eventoFull.recebedor.grau = grau_parentesco;
    }
    const mkBody = (cliente, full) => {
      const doc = { tipo: 'MINUTA', tipo_op: 'MINUTA', cliente, minuta: parseInt(minuta), eventos: [full ? eventoFull : evento] };
      if (full && foto_base64 && foto_nome) doc.anexos = [{ arquivo: { nome: foto_nome, dados: foto_base64 } }];
      return { auth: { usuario: b.usuario, senha: b.senha }, documentos: [doc] };
    };
    const msgOf = j => JSON.stringify(j || {}).toLowerCase();

    let r, j, lastCliente = '';
    if (req.body && req.body.dry_run) return res.status(200).json({ dry: true, cands, nReais, dump: JSON.stringify(chkJson).substring(0, 3500) });
    const lista = cands.length ? cands : [''];
    const tentados = [];
    for (let i = 0; i < lista.length && i < 6; i++) {
      if (i > 0) await sleep(400);
      lastCliente = lista[i]; tentados.push(lastCliente);
      ({ resp: r, json: j } = await safePost(apiUrl, mkBody(lastCliente, true), token));
      if (r.ok) return res.status(r.status).json(j);
      if (!msgOf(j).includes('cliente')) break;
    }

    if (!msgOf(j).includes('cliente')) {
      await sleep(400);
      const { resp: r2, json: j2 } = await safePost(apiUrl, mkBody(lastCliente, false), token);
      if (r2.ok) return res.status(r2.status).json({ ...j2, _aviso: 'Registrado sem foto/recebedor.' });
      r = r2; j = j2;
    }

    const doc0 = Array.isArray(minutaData) ? minutaData[0] : minutaData;
    const keys0 = doc0 && typeof doc0 === 'object' ? Object.keys(doc0) : [];
    const sentBody = JSON.stringify(mkBody(lastCliente, false));
    return res.status(r.status).json({ ...j, _debug_sent: sentBody.substring(0, 300), _cands: nReais + '/' + cands.length, _tentados: tentados.join(','), _dump: JSON.stringify(chkJson).substring(0, 600), _minuta_keys: keys0.join(',').substring(0, 200) });

  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
