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
  if (!codigo && !chave && !cte) return res.status(400).json({ error: 'Informe "codigo" (minuta) ou "chave" (CT-e).' });

  try {
    const token = await login(b);
    if (cte) {
      // Busca pelo número curto do CT-e: os números de minuta e de CT-e andam juntos; estima a minuta e confere em lotes
      const T = parseInt(String(cte).replace(/\D/g, ''));
      const ANC = { porto: [318236, 44229], ptx: [7880, 7548] };
      let am = parseInt(req.query.ref_min), ac = parseInt(req.query.ref_cte);
      if (!(am > 0 && ac > 0)) { const d = ANC[base]; if (d) { am = d[0]; ac = d[1]; } }
      if (!(am > 0 && ac > 0)) return res.status(404).json({ error: 'Sem referência para esta empresa. Faça uma baixa pela chave/minuta uma vez para calibrar.' });
      const sleepMs = ms => new Promise(r => setTimeout(r, ms));
      const visto = new Set(); let g = am + (T - ac); let reqs = 0; let lo = null, hi = null, best = null; const k0 = parseInt(req.query.cont_k) || 0; let kEnd = k0; if (req.query.cont_best) best = [parseInt(req.query.cont_best), 0];
      const t0 = Date.now(); let dir = (T >= ac ? 1 : -1);
      for (let it = 0; !req.query.cont_best && it < 4 && g > 0 && Date.now() - t0 < 7500; it++) {
        const ini = Math.max(1, g - 20), fim = g + 20, lote = [];
        for (let m = ini; m <= fim; m++) if (!visto.has(m)) { visto.add(m); lote.push(m); }
        if (!lote.length) { g += dir * 41; continue; }
        if (reqs++) await sleepMs(300);
        const rr = await fetch(b.url + '/tracking/ocorrencias/minuta?codigo=' + lote.join(','), { headers: { Authorization: 'Bearer ' + token } });
        const jj = await rr.json().catch(() => ({})); if (rr.status === 429) { await sleepMs(900); }
        const pares = [];
        for (const itm of (Array.isArray(jj.data) ? jj.data : [])) {
          const dd = Array.isArray(itm.dados) ? itm.dados : [];
          const cn = (dd.find(x => x.cte_numero) || {}).cte_numero;
          if (cn && Math.abs(parseInt(String(cn).split('-')[0]) - T) < 3000) pares.push([parseInt(itm.documento), parseInt(String(cn).split('-')[0]), String(cn)]);
        }
        const hit = pares.find(p => p[1] === T);
        if (hit) return res.status(200).json({ _minuta: String(hit[0]), _cte: hit[2], _passos: reqs });
        for (const p of pares) {
          if (!best || Math.abs(p[1] - T) < Math.abs(best[1] - T)) best = p;
          if (p[1] < T && (!lo || p[1] > lo[1])) lo = p;
          if (p[1] > T && (!hi || p[1] < hi[1])) hi = p;
        }
        if (lo && hi) {
          if (hi[0] - lo[0] <= 1 || hi[1] - lo[1] <= 1) break;   // vizinhos: o CT-e não existe nesta empresa
          g = Math.round(lo[0] + (T - lo[1]) * (hi[0] - lo[0]) / (hi[1] - lo[1]));
        } else if (lo) { g = lo[0] + (T - lo[1]); if (visto.has(g)) g += 41; }
        else if (hi) { g = hi[0] - (hi[1] - T); if (visto.has(g)) g -= 41; }
        else { g += dir * 41; }
      }
      // Fase 2: a numeração é embaralhada localmente; varre em volta do vizinho mais próximo, em lotes alternados
      if (best) {
        for (let k = k0; k < k0 + 14 && Date.now() - t0 < 8000; k++) {
          kEnd = k + 1;
          const cen = best[0] + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 41;
          const lote = [];
          for (let m = Math.max(1, cen - 20); m <= cen + 20; m++) if (!visto.has(m)) { visto.add(m); lote.push(m); }
          if (!lote.length) continue;
          await sleepMs(300); reqs++;
          const rr = await fetch(b.url + '/tracking/ocorrencias/minuta?codigo=' + lote.join(','), { headers: { Authorization: 'Bearer ' + token } });
          if (rr.status === 429) await sleepMs(900);
          const jj = await rr.json().catch(() => ({}));
          for (const itm of (Array.isArray(jj.data) ? jj.data : [])) {
            const cn = ((Array.isArray(itm.dados) ? itm.dados : []).find(x => x.cte_numero) || {}).cte_numero;
            if (cn && parseInt(String(cn).split('-')[0]) === T) return res.status(200).json({ _minuta: String(itm.documento), _cte: String(cn), _passos: reqs });
          }
        }
      }
      if (best && kEnd < 90) return res.status(200).json({ _continuar: true, _best: best[0], _k: kEnd, _passos: reqs });
      return res.status(404).json({ error: 'CT-e ' + T + ' não encontrado nesta empresa. Confira o número e a empresa.', _passos: reqs });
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
