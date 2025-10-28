import React, { useEffect, useMemo, useRef, useState } from 'react'
import { loadPDF, extractPerPage, parseYAML, embedAll, cosineSim, validateValue, type Schema, pickKeywords } from './lib'

type CampoHit = {
  campo: string
  pageIndex: number
  similaridade: number
  snippet: string
  erros: string[]
  keywords: string[]
}

export default function App(){
  const [yamlFile, setYamlFile] = useState<File|null>(null)
  const [pdfFile, setPdfFile] = useState<File|null>(null)
  const [schema, setSchema] = useState<Schema|null>(null)
  const [pages, setPages] = useState<Awaited<ReturnType<typeof extractPerPage>>>([])
  const [pdf, setPdf] = useState<any>(null)
  const [pageIndex, setPageIndex] = useState<number>(0)
  const [hits, setHits] = useState<CampoHit[]>([])
  const canvasRef = useRef<HTMLCanvasElement|null>(null)
  const overlayRef = useRef<HTMLDivElement|null>(null)

  async function handleLoadYAML(){
    if (!yamlFile) return
    const text = await yamlFile.text()
    setSchema(parseYAML(text))
  }

  async function handleLoadPDF(){
    if (!pdfFile) return
    const { pdf } = await loadPDF(pdfFile)
    setPdf(pdf)
    const perPage = await extractPerPage(pdf, 1.5)
    setPages(perPage)
    setPageIndex(0)
  }

  async function runCompare(){
    if (!schema || !pages.length) return
    // Embed all page texts
    const pageTexts = pages.map(p => p.fullText)
    const pageEmb = await embedAll(pageTexts)
    const newHits: CampoHit[] = []

    for (const field of schema.campos){
      const q = (field.rotulos||[]).join(' ')
      const [qEmb] = await embedAll([q])
      // best page
      let bestIdx = 0, bestScore = -1
      for (let i=0;i<pages.length;i++){
        const score = cosineSim(qEmb as number[], pageEmb[i] as number[])
        if (score > bestScore){ bestScore = score; bestIdx = i }
      }
      const pageText = pages[bestIdx].fullText || ''
      const errs = validateValue(field as any, pageText)
      const snippet = pageText.slice(0, 800)
      const keywords = pickKeywords(snippet, 6)
      newHits.push({ campo: field.id, pageIndex: bestIdx, similaridade: Number(bestScore.toFixed(3)), snippet, erros, keywords })
    }
    setHits(newHits)
    if (newHits.length) setPageIndex(newHits[0].pageIndex)
  }

  // draw current page
  useEffect(()=>{
    if (!pages.length) return
    const page = pages[pageIndex]
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')!
    canvas.width = page.viewport.width
    canvas.height = page.viewport.height
    // render via pdf.js again for fidelity
    (async ()=>{
      const pg = await pdf.getPage(pageIndex+1)
      await pg.render({ canvasContext: ctx as any, viewport: pg.getViewport({ scale: page.viewport.scale }) } as any).promise
      // after render, draw highlights
      drawHighlights()
    })()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pages, pageIndex, hits])

  function drawHighlights(){
    const page = pages[pageIndex]
    if (!page) return
    const overlay = overlayRef.current!
    overlay.innerHTML = ''

    // gather keywords for this page based on hits referencing it
    const kws = new Set<string>()
    for (const h of hits){
      if (h.pageIndex === pageIndex){
        h.keywords.forEach(k => kws.add(k))
      }
    }
    if (!kws.size) return

    // naive match: if text item contains a keyword, mark a box
    for (const it of page.items){
      const s = (it.str||'').toLowerCase()
      if (!s) continue
      let matched = false
      for (const kw of kws){
        if (kw && s.includes(kw)){ matched = true; break }
      }
      if (!matched) continue
      const [a,b,c,d,e,f] = it.transform // matrix
      // approximate bbox
      const x = e, y = f - 10 // adjust baseline
      const w = it.width
      const h = 14 // approx line height
      const div = document.createElement('div')
      div.className = 'hl'
      div.style.left = x + 'px'
      div.style.top = y + 'px'
      div.style.width = Math.max(4, w) + 'px'
      div.style.height = h + 'px'
      overlay.appendChild(div)
    }
  }

  return (
    <div style={{minHeight:'100vh'}}>
      <header style={{padding:'16px 24px', background:'#fff', boxShadow:'0 1px 8px rgba(0,0,0,0.06)'}}>
        <h1 style={{margin:0, fontSize:22}}>Comparador + PDF Viewer (client-side)</h1>
        <p style={{margin:0, color:'#666'}}>Destaque visual da evidência por página (PDF textual).</p>
      </header>

      <main style={{maxWidth:1200, margin:'0 auto', padding:24}} className="viewer">
        <aside className="sidebar card">
          <h3 style={{marginTop:0}}>Arquivos</h3>
          <div>
            <label><b>Schema YAML: </b></label>
            <input type="file" accept=".yaml,.yml" onChange={(e)=>setYamlFile(e.target.files?.[0] || null)} />
            <button className="btn" style={{marginTop:8}} onClick={handleLoadYAML} disabled={!yamlFile}>Ler YAML</button>
            {schema && <p style={{fontSize:12,marginTop:6}}>{schema.nome || 'schema'} — {schema.campos.length} campos</p>}
          </div>
          <div style={{marginTop:12}}>
            <label><b>Documento (PDF textual): </b></label>
            <input type="file" accept=".pdf" onChange={(e)=>setPdfFile(e.target.files?.[0] || null)} />
            <button className="btn" style={{marginTop:8}} onClick={handleLoadPDF} disabled={!pdfFile}>Carregar PDF</button>
            {!!pages.length && <p style={{fontSize:12,marginTop:6}}>{pages.length} página(s)</p>}
          </div>

          <div style={{marginTop:16}}>
            <button className="btn" onClick={runCompare} disabled={!schema || !pages.length}>Comparar</button>
          </div>

          {hits.length > 0 && (
            <div style={{marginTop:16}}>
              <h4>Campos & páginas</h4>
              <ul style={{paddingLeft:18, marginTop:8}}>
                {hits.map(h => (
                  <li key={h.campo} style={{marginBottom:8}}>
                    <a href="#" onClick={(e)=>{e.preventDefault(); setPageIndex(h.pageIndex)}}>
                      <b>{h.campo}</b> → pág. {h.pageIndex+1} (sim: {h.similaridade.toFixed(3)})
                    </a>
                    {h.erros.length ? <ul style={{margin:'6px 0 0 18px'}}>{h.erros.map((e,i)=><li key={i}>{e}</li>)}</ul> : <div style={{color:'#047857'}}>OK</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </aside>

        <section className="card" style={{flex:1}}>
          <div style={{display:'flex', alignItems:'center', gap:8, marginBottom:8}}>
            <button className="btn" onClick={()=>setPageIndex(i=>Math.max(0, i-1))} disabled={!pages.length || pageIndex===0}>◀</button>
            <div>Página {pageIndex+1} / {pages.length || 0}</div>
            <button className="btn" onClick={()=>setPageIndex(i=>Math.min((pages.length-1), i+1))} disabled={!pages.length || pageIndex>=pages.length-1}>▶</button>
          </div>

          <div className="canvas-wrap" style={{position:'relative'}}>
            <canvas ref={canvasRef} style={{display:'block'}}/>
            <div ref={overlayRef} style={{position:'absolute', left:0, top:0}}/>
          </div>
        </section>
      </main>
    </div>
  )
}
