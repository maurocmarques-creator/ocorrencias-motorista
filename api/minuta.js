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

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const { base, codigo, chave, cte, serie } = req.query;
  const b = BASES[base];
  if (!b)      return res.status(400).json({ error: 'Base inválida. Use: porto, ptx ou pex.' });
  if (!codigo && !chave && !cte && !req.query.probe) return res.status(400).json({ error: 'Informe "codigo" (minuta) ou "chave" (CT-e).' });

  try {
    const token = await login(b);
    if (req.query.probe && /^\/tracking\//.test(req.query.probe)) {
      const pr = await fetch(b.url + req.query.probe, { headers: { Authorization: 'Bearer ' + token } });
      return res.status(200).json({ status: pr.status, body: (await pr.text()).substring(0, 700) });
    }
    if (cte) {
      const n = String(cte).replace(/\D/g, ''), sr = String(serie || '1').replace(/\D/g, '') || '1';
      const tent = [];
      const variantes = ['numero=' + n + '&serie=' + sr, 'numero=' + n, 'cte=' + n + '&serie=' + sr, 'cte=' + n, 'nr_cte=' + n, 'numero_cte=' + n + '&serie=' + sr];
      for (const q of variantes) {
        const rr = await fetch(b.url + '/tracking/ocorrencias/cte?' + q, { headers: { Authorization: 'Bearer ' + token } });
        const txt = await rr.text(); let jj = {}; try { jj = JSON.parse(txt); } catch (_) {}
        const it = Array.isArray(jj.data) ? jj.data[0] : null;
        const dd = it && Array.isArray(it.dados) ? it.dados : [];
        const mi = dd.find(x => /minuta/i.test(String(x.tipo || '')) && x.numero);
        tent.push(q + ' -> ' + rr.status + (mi ? ' OK' : ' ' + txt.substring(0, 80)));
        if (mi) { jj._minuta = String(mi.numero); jj._via = q; return res.status(200).json(jj); }
      }
      return res.status(404).json({ error: 'CT-e ' + n + ' não encontrado nesta empresa.', _tentativas: tent });
    }
    const url = chave ? `${b.url}/tracking/ocorrencias/cte?chave=${encodeURIComponent(chave)}` : `${b.url}/tracking/ocorrencias/minuta?codigo=${codigo}`;
    const r = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` }
    });
    const j = await r.json();
    if (chave) {
      const it = Array.isArray(j.data) ? j.data[0] : null;
      const dados = it && Array.isArray(it.dados) ? it.dados : [];
      const mi = dados.find(x => /minuta/i.test(String(x.tipo || '')) && x.numero);
      j._minuta = mi ? String(mi.numero) : null;
      if (!j._minuta) j.error = (it && it.message) || 'CT-e não encontrado nesta empresa.';
    }
    return res.status(r.status).json(j);
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
}
