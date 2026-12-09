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
  return { resp, json };
}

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

    // Monta evento base
    const eventoBase = { codigo: parseInt(codigo), data: data_evento || agora() };
    if (obs) eventoBase.obs = obs;
    if (nome_recebedor || doc_recebedor) {
      eventoBase.recebedor = { nome: nome_recebedor || '' };
      if (doc_recebedor)  eventoBase.recebedor.documento = doc_recebedor;
      if (grau_parentesco) eventoBase.recebedor.grau = grau_parentesco;
    }

    // Monta documento completo (com foto)
    const documento = {
      tipo:    'MINUTA',
      tipo_op: 'MINUTA',
      cliente: cnpj || '',
      minuta:  parseInt(minuta),
      eventos: [eventoBase]
    };
    if (cnpj) documento.cliente = cnpj;
    if (foto_base64 && foto_nome) {
      documento.anexos = [{ arquivo: { nome: foto_nome, dados: foto_base64 } }];
    }

    // Tentativa 1 — body completo
    const body1 = { documentos: [documento] };
    let { resp: r, json: j } = await safePost(apiUrl, withAuth(body1), token);
    if (r.ok) return res.status(r.status).json(j);

    const erroStr = (j.error || j.message || '').toLowerCase();
    const isDataErr = erroStr.includes('dados') || erroStr.includes('enviados');

    if (isDataErr) {
      const ev = { codigo: parseInt(codigo), data: data_evento || agora() };

      // Tentativa 2 — sem foto, sem recebedor, campo "ocorrencias"
      await sleep(200);
      const b2 = { documentos: [{ tipo: 'MINUTA', tipo_op: 'MINUTA', cliente: cnpj || '', minuta: parseInt(minuta), ocorrencias: [ev] }] };
      if (cnpj) b2.documentos[0].cliente = cnpj;
      const { resp: r2, json: j2 } = await safePost(apiUrl, withAuth(b2), token);
      if (r2.ok) return res.status(r2.status).json({ ...j2, _aviso: 'OK: campo ocorrencias.' });

      // Tentativa 3 — campo "eventos" mínimo
      await sleep(200);
      const b3 = { documentos: [{ tipo: 'MINUTA', tipo_op: 'MINUTA', cliente: cnpj || '', minuta: parseInt(minuta), eventos: [ev] }] };
      if (cnpj) b3.documentos[0].cliente = cnpj;
      const { resp: r3, json: j3 } = await safePost(apiUrl, withAuth(b3), token);
      if (r3.ok) return res.status(r3.status).json({ ...j3, _aviso: 'OK: eventos minimo.' });

      j = j3; r = r3;
    }

    // Retorna erro com debug
    const sentBody = JSON.stringify(body1).replace(/"dados":"[^"]{20,}"/g, '"dados":"[BASE64...]"');
    return res.status(r.status).json({ ...j, _debug_sent: sentBody.substring(0, 400) });

  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
