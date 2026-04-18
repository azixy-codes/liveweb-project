function initDashboard() {
  const cpuEl = document.getElementById('cpuMetric');
  const ramEl = document.getElementById('ramMetric');
  const ctx = document.getElementById('chart').getContext('2d');

  const labels = [];
  const cpuData = [];
  const ramData = [];
  const MAX_POINTS = 30;

  const chart = new Chart(ctx, {
    type: 'line',
    data: {
      labels,
      datasets: [
        { label: 'CPU %', data: cpuData, borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.1)', tension: 0.3, fill: true },
        { label: 'RAM %', data: ramData, borderColor: '#f59e0b', backgroundColor: 'rgba(245,158,11,0.1)', tension: 0.3, fill: true }
      ]
    },
    options: {
      responsive: true,
      animation: false,
      scales: { y: { min: 0, max: 100 } }
    }
  });

  const es = new EventSource('/api/dashboard/stream');
  es.onmessage = (e) => {
    const { cpu, ram, ts } = JSON.parse(e.data);

    cpuEl.textContent = cpu + '%';
    ramEl.textContent = ram + '%';
    cpuEl.className = 'metric ' + severity(cpu);
    ramEl.className = 'metric ' + severity(ram);

    labels.push(new Date(ts).toLocaleTimeString('fr-FR'));
    cpuData.push(cpu);
    ramData.push(ram);
    if (labels.length > MAX_POINTS) { labels.shift(); cpuData.shift(); ramData.shift(); }
    chart.update('none');
  };

  function severity(v) {
    if (v > 95) return 'crit';
    if (v > 85) return 'warn';
    return '';
  }
}
