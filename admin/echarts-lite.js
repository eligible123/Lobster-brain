(function () {
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function colorAt(i) { return ['#2563eb', '#0f9f6e', '#dc2626', '#b7791f', '#6d28d9', '#0891b2'][i % 6]; }
  function renderBar(el, option) {
    clear(el);
    const data = option.series && option.series[0] ? option.series[0].data || [] : [];
    const labels = option.xAxis ? option.xAxis.data || [] : [];
    const max = Math.max(1, ...data.map(Number));
    const wrap = document.createElement('div');
    wrap.style.cssText = 'height:100%;display:flex;align-items:end;gap:10px;padding:12px 8px 24px;';
    data.forEach((value, index) => {
      const item = document.createElement('div');
      item.style.cssText = 'flex:1;height:100%;display:flex;align-items:end;justify-content:center;position:relative;';
      item.innerHTML = `<div style="width:100%;max-width:52px;height:${Math.max(6, Number(value) / max * 100)}%;background:${colorAt(index)};border-radius:6px 6px 0 0;color:white;font:700 12px sans-serif;text-align:center;padding-top:4px">${value}</div><div style="position:absolute;bottom:-22px;left:0;right:0;text-align:center;color:#697386;font:12px sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${labels[index] || ''}</div>`;
      wrap.appendChild(item);
    });
    el.appendChild(wrap);
  }
  function renderPie(el, option) {
    clear(el);
    const data = option.series && option.series[0] ? option.series[0].data || [] : [];
    const total = Math.max(1, data.reduce((sum, item) => sum + Number(item.value || 0), 0));
    let acc = 0;
    const stops = data.map((item, index) => { const start = acc / total * 360; acc += Number(item.value || 0); const end = acc / total * 360; return `${colorAt(index)} ${start}deg ${end}deg`; }).join(', ');
    const wrap = document.createElement('div');
    wrap.style.cssText = 'height:100%;display:grid;grid-template-columns:150px 1fr;align-items:center;gap:18px;padding:8px;';
    wrap.innerHTML = `<div style="width:140px;height:140px;border-radius:50%;background:conic-gradient(${stops || '#e5e7eb 0deg 360deg'})"></div><div style="display:grid;gap:8px;color:#364152;font:13px sans-serif">${data.map((item, index) => `<div><span style="display:inline-block;width:10px;height:10px;background:${colorAt(index)};border-radius:2px;margin-right:6px"></span>${item.name}: ${item.value}</div>`).join('')}</div>`;
    el.appendChild(wrap);
  }
  window.echarts = { init(el) { return { setOption(option) { const type = option.series && option.series[0] ? option.series[0].type : 'bar'; type === 'pie' ? renderPie(el, option) : renderBar(el, option); }, resize() {} }; } };
})();
