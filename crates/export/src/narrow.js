function (nonce) {
  addEventListener('load', function () {
    var root = document.documentElement;
    var body = document.querySelector('body');
    var limit = window.innerWidth + 1;
    // Inside a box that clips or scrolls its own content, nothing widens the page.
    var contained = function (element) {
      for (var up = element.parentElement; up && up !== body && up !== root; up = up.parentElement) {
        if (getComputedStyle(up).overflowX !== 'visible') return true;
      }
      return false;
    };
    // How far right an element reaches: its box, or its own text when that spills out of the box.
    var edge = function (element) {
      var style = getComputedStyle(element);
      if (style.visibility === 'hidden') return 0;
      var box = element.getBoundingClientRect();
      var right = box.width ? box.right : 0;
      if (style.overflowX !== 'visible' && element !== body) return right;
      Array.from(element.childNodes).forEach(function (child) {
        if (child.nodeType !== 3 || !child.textContent.trim()) return;
        var range = document.createRange();
        range.selectNodeContents(child);
        right = Math.max(right, range.getBoundingClientRect().right);
      });
      return right;
    };
    var named = [];
    var offenders = [];
    [body].concat(Array.from(body.querySelectorAll('*'))).forEach(function (element) {
      // Only the outermost: what is inside a wide element is wide because of it.
      if (named.some(function (outer) { return outer.contains(element); })) return;
      var right = edge(element);
      if (right <= limit || contained(element)) return;
      named.push(element);
      if (offenders.length >= 10) return;
      var id = element.getAttribute('id');
      var classes = (element.getAttribute('class') || '').split(/\s+/).filter(Boolean).slice(0, 2);
      offenders.push({
        element: (element.localName + (id ? '#' + id : '') + classes.map(function (name) { return '.' + name; }).join('')).slice(0, 120),
        id: (element.getAttribute('data-cn-id') || '').slice(0, 120) || null,
        right: Math.round(right)
      });
    });
    var out = document.createElement('script');
    out.id = nonce;
    out.type = 'application/json';
    out.textContent = JSON.stringify({ viewport: window.innerWidth, width: root.scrollWidth, offenders: offenders }).replace(/</g, '\\u003c');
    body.appendChild(out);
  });
}
