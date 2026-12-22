const BASES = {
  porto: {
    url:     'https://azportoex.brudam.com.br/api/v1',
    usuario: '80f260dcd0a7764a0e1b32e4c6595730',
    senha:   '74bd7c5a2b5c62de4e333264dd69e2a46f4b7f4e3ebfb4adf91ad56972622d63',
    roots:   ['22725000']
  },
  ptx: {
    url:     'https://ptxtransporte.brudam.com.br/api/v1',
    usuario: 'b45831041f9926f61af06e982cd70e63',
    senha:   '55f13643587f0f9762df795d7cd1f81ef13faec2f789abac62fb77f7a3df1537',
    roots:   ['66511556']
  },
  pex: {
    url:     'https://pexlogistica.brudam.com.br/api/v1',
    usuario: '19657d11bf9e3384271a8e455631ee4e',
    senha:   '7546b7457a2c0f2efb39524eb00fa5e858f3b4d8b03ecbf182687e8b4a93a5ba',
    roots:   ['65376553']
  }
};
const NOMES = { porto: 'Az Portoex', ptx: 'PTX Transporte', pex: 'Pex Logística' };

const sleep = ms => new Promise(r => setTimeout(r, ms));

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

async function jsonOf(resp) {
  const text = await resp.text();
  try { return JSON.parse(text); } catch { return { error: `HTTP ${resp.status}: resposta não-JSON do servidor` }; }
}

async function login(base) {
  const r = await fetch(`${base.url}/acesso/auth/login`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ usuario: base.usuario, senha: base.senha })
  });
  const j = await jsonOf(r);
  if (!j.data?.access_key) throw new Error('Falha no login: ' + (j.message || j.error));
  return j.data.access_key;
}

function agora() {
  const d = new Date();
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// Consulta a minuta numa base. found = existe com histórico (status 1 e dados preenchidos)
async function consultaMinuta(base, token, minuta) {
  const r = await fetch(`${base.url}/tracking/ocorrencias/minuta?codigo=${minuta}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  const j = await jsonOf(r);
  const item = Array.isArray(j.data) ? j.data[0] : (j.data || j);
  const found = !!(item && (item.status === 1 || item.status === '1') && Array.isArray(item.dados) && item.dados.length > 0);
  return { found, raw: j };
}

async function safePost(url, body, token) {
  const resp = await fetch(url, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body:    JSON.stringify(body)
  });
  const json = await jsonOf(resp);
  // A Brudam devolve HTTP 200 mesmo quando o documento falha internamente (data[].status = 0)
  if (resp.ok && Array.isArray(json?.data)) {
    const bad = json.data.find(d => d && (d.status === 0 || d.status === '0'));
    if (bad) return { ok: false, status: 422, json: { error: bad.message || 'Falha ao registrar.', _inner: true, data: json.data } };
  }
  return { ok: resp.ok, status: resp.status, json };
}

// Registra a ocorrência numa base
async function registrar(baseKey, b, token, minutaRaw, p) {
  const apiUrl = `${b.url}/tracking/ocorrencias`;

  // Candidatos a CPF/CNPJ do cliente: front -> destinatário da minuta -> outros CNPJ/CPF -> CNPJ da própria base
  const cands = [];
  const add = v => { const d = String(v == null ? '' : v).replace(/\D/g, ''); if (validDoc(d) && !cands.includes(d)) cands.push(d); };
  add(p.cnpj);
  const walk = (o, pass, depth) => {
    if (!o || typeof o !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === 'object') walk(v, pass, depth + 1);
      else if (/cnpj|cpf/i.test(k) && (pass === 2 || /dest/i.test(k))) add(v);
    }
  };
  walk(minutaRaw, 1, 0);
  walk(minutaRaw, 2, 0);
  const nReais = cands.length;
  for (const rt of b.roots) { add(cnpjFromRoot(rt, '0001')); add(cnpjFromRoot(rt, '0002')); }

  const evento = { codigo: parseInt(p.codigo), data: p.data_evento || agora() };
  if (p.obs) evento.obs = p.obs;
  const eventoFull = { ...evento };
  if (p.nome_recebedor || p.doc_recebedor) {
    eventoFull.recebedor = { nome: String(p.nome_recebedor || '').substring(0, 30) };
    eventoFull.recebedor.documento = String(p.doc_recebedor || '').replace(/\D/g, '') || '00000';
    if (p.grau_parentesco)  eventoFull.recebedor.grau = p.grau_parentesco;
  }
  const mkBody = (cliente, full) => {
    const doc = { tipo: 'MINUTA', tipo_op: 'MINUTA', cliente, minuta: parseInt(p.minuta), eventos: [full ? eventoFull : evento] };
    if (full && p.foto_base64 && p.foto_nome) doc.anexos = [{ arquivo: { nome: p.foto_nome, dados: p.foto_base64 } }];
    return { auth: { usuario: b.usuario, senha: b.senha }, documentos: [doc] };
  };
  const msgOf = j => JSON.stringify(j || {}).toLowerCase();

  let res, lastCliente = '';
  const tentados = [];
  const lista = cands.length ? cands : [''];
  for (let i = 0; i < lista.length && i < 6; i++) {
    if (i > 0) await sleep(400);
    lastCliente = lista[i]; tentados.push(lastCliente);
    res = await safePost(apiUrl, mkBody(lastCliente, true), token);
    if (res.ok) return { ok: true, status: res.status, json: res.json, cliente: lastCliente };
    if (!msgOf(res.json).includes('cliente')) break;
  }

  // Erro que não é de cliente nem de "documento não localizado": repete o envio COMPLETO (nunca descarta foto/recebedor)
  if (!msgOf(res.json).includes('cliente') && !res.json._inner) {
    const primeiro = JSON.stringify(res.json).substring(0, 300);
    await sleep(1200);
    const r2 = await safePost(apiUrl, mkBody(lastCliente, true), token);
    if (r2.ok) return { ok: true, status: r2.status, json: r2.json, cliente: lastCliente };
    res = { ...r2, json: { ...r2.json, _erro_primeiro: primeiro } };
  }

  return {
    ok: false, status: res.status,
    json: { ...res.json, _tentados: tentados.join(','), _cands: nReais + '/' + cands.length, _debug_sent: JSON.stringify(mkBody(lastCliente, false)).substring(0, 300) }
  };
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST')    return res.status(405).json({ error: 'Método não permitido.' });

  const p = req.body || {};
  const { base, minuta, codigo } = p;

  if (!BASES[base]) return res.status(400).json({ error: 'Base inválida.' });
  if (!minuta)      return res.status(400).json({ error: 'Número da minuta obrigatório.' });
  if (!codigo)      return res.status(400).json({ error: 'Código da ocorrência obrigatório.' });

  try {
    // 1) Base escolhida
    let baseKey = base;
    let b = BASES[baseKey];
    let token = await login(b);
    let chk = await consultaMinuta(b, token, minuta);
    let aviso = null;

    if (p.dry_run) {
      return res.status(200).json({ dry: true, baseUsada: baseKey, found: chk.found, aviso, dump: JSON.stringify(chk.raw).substring(0, 1500) });
    }

    // MODO COMPROVANTE (exceção temporária): se a minuta já tem baixa, anexa só o comprovante (código 105) e mantém a baixa
    let modo = 'baixa';
    if (p.modo_comprovante) {
      const dados = (Array.isArray(chk.raw && chk.raw.data) && chk.raw.data[0] && Array.isArray(chk.raw.data[0].dados)) ? chk.raw.data[0].dados : [];
      const jaEntregue = dados.some(d => /ENTREGA REALIZADA/i.test(String(d.descricao || '')));
      if (jaEntregue) {
        if (!p.foto_base64) return res.status(400).json({ error: 'Comprovante (foto) obrigatório para anexar.' });
        modo = 'anexo';
        p.codigo = 105; p.nome_recebedor = null; p.doc_recebedor = null; p.grau_parentesco = null;
        p.obs = 'Comprovante anexado - baixa ja existente mantida';
      }
    }

    await sleep(350);
    const out = await registrar(baseKey, b, token, chk.raw, p);
    if (out.ok) {
      return res.status(out.status).json({ ...out.json, _modo: modo, _base: baseKey, _empresa: NOMES[baseKey], ...(aviso ? { _aviso: aviso } : {}) });
    }

    // Falhou: minuta não localizada na empresa escolhida (NÃO troca de empresa: números de minuta se repetem entre empresas)
    if (out.json?._inner && /localizad/i.test(String(out.json.error))) {
      return res.status(404).json({ error: `Minuta ${minuta} não localizada na empresa ${NOMES[baseKey]}. Confira se a empresa selecionada e o número MD (minuta, não o CT-e) estão corretos.` });
    }
    return res.status(out.status).json(out.json);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
