/**
 * The script of {@link ./pptx.ts}: it runs in the isolated browser, never in this process. Given `show` -1 it
 * leaves as the page's only content what the text of every slide is and where; given a slide's index it leaves
 * only that slide, with the text it would report made invisible, to be pictured.
 */
export const LAYOUT_SCRIPT = String.raw`function (nonce, show) {
  addEventListener('load', function () {
    var picture = show >= 0;
    var slides = Array.from(document.querySelectorAll('body > section.slide'));
    var hex = function (color) {
      var parts = color.match(/[\d.]+/g);
      if (!/^rgb/.test(color) || !parts || (parts.length > 3 && Number(parts[3]) === 0)) return null;
      return parts.slice(0, 3).map(function (part) { return Math.min(255, Math.round(Number(part))).toString(16).padStart(2, '0'); }).join('').toUpperCase();
    };
    var hide = function (element) {
      element.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
      element.style.setProperty('text-shadow', 'none', 'important');
      element.style.setProperty('text-decoration-color', 'transparent', 'important');
    };
    var runOf = function (text, element) {
      var style = getComputedStyle(element);
      var transform = style.textTransform;
      if (transform === 'uppercase') text = text.toUpperCase();
      if (transform === 'lowercase') text = text.toLowerCase();
      if (transform === 'capitalize') text = text.replace(/(^|\s)(\S)/g, function (all, space, letter) { return space + letter.toUpperCase(); });
      return {
        text: text.slice(0, 5000),
        font: style.fontFamily.split(',')[0].replace(/["']/g, '').slice(0, 200),
        size: parseFloat(style.fontSize) || 16,
        color: hex(style.color) || '000000',
        bold: Number(style.fontWeight) >= 600,
        italic: style.fontStyle !== 'normal',
        underline: style.textDecorationLine.indexOf('underline') >= 0,
        breakLine: false
      };
    };
    var runsIn = function (node, parent, runs) {
      if (node.nodeType === 3) {
        var pre = getComputedStyle(parent).whiteSpace.indexOf('pre') === 0;
        var pieces = pre ? node.textContent.split('\n') : [node.textContent.replace(/\s+/g, ' ')];
        pieces.forEach(function (piece, at) {
          if (at > 0 && runs.length) runs[runs.length - 1].breakLine = true;
          if (piece) runs.push(runOf(piece, parent));
        });
      } else if (node.nodeType === 1) {
        if (node.localName === 'br') { if (runs.length) runs[runs.length - 1].breakLine = true; return; }
        if (getComputedStyle(node).display === 'none') return;
        Array.from(node.childNodes).forEach(function (child) { runsIn(child, node, runs); });
      }
    };
    var trimmed = function (runs) {
      var start = true;
      runs.forEach(function (run) {
        if (start) run.text = run.text.replace(/^ +/, '');
        start = run.breakLine || (start && !run.text);
      });
      runs = runs.filter(function (run) { return run.text || run.breakLine; });
      var last = runs[runs.length - 1];
      if (last) { last.text = last.text.replace(/ +$/, ''); last.breakLine = false; }
      return runs.filter(function (run) { return run.text || run.breakLine; }).slice(0, 500);
    };
    var read = function (slide) {
      var origin = slide.getBoundingClientRect();
      var boxes = [];
      var flat = { dibujo: 0, imagen: 0, control: 0, texto: 0 };
      var add = function (element, nodes, whole) {
        var runs = [];
        nodes.forEach(function (node) { runsIn(node, element, runs); });
        runs = trimmed(runs);
        if (!runs.length || boxes.length >= 300) return false;
        var range = document.createRange();
        range.setStartBefore(nodes[0]);
        range.setEndAfter(nodes[nodes.length - 1]);
        var ink = range.getBoundingClientRect();
        if (!ink.width || !ink.height) return false;
        var style = getComputedStyle(element);
        var x = ink.left, width = ink.width;
        if (whole && /^(block|list-item|table-cell|flow-root)$/.test(style.display)) {
          var box = element.getBoundingClientRect();
          var left = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
          x = box.left + left;
          width = box.width - left - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
        }
        var align = style.textAlign === 'center' ? 'center' : /right|end/.test(style.textAlign) ? 'right' : style.textAlign === 'justify' ? 'justify' : 'left';
        var line = parseFloat(style.lineHeight) || 0;
        // Another machine's font is never exactly as wide: a line that fits here gets room not to wrap there.
        if (ink.height < (line || runs[0].size * 1.2) * 1.5) {
          var slack = width * 0.06 + 4;
          if (align === 'center') x -= slack / 2;
          if (align === 'right') x -= slack;
          width += slack;
        }
        var bullet = 'none', number = 1;
        if (whole && style.display === 'list-item' && style.listStyleType !== 'none') {
          bullet = element.parentElement && element.parentElement.localName === 'ol' ? 'number' : 'bullet';
          number = Array.from(element.parentElement.children).indexOf(element) + 1 || 1;
        }
        var y = ink.top, height = ink.height;
        if (whole && /^(block|list-item|table-cell|flow-root)$/.test(style.display)) {
          var own = element.getBoundingClientRect();
          var above = parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop);
          y = own.top + above;
          height = own.height - above - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom);
        } else if (line) {
          // The line box starts above the letters' own rectangle by half of what the line adds to them.
          var lead = Math.max(0, (line - runs[0].size * 1.15) / 2);
          y -= lead;
          height += lead * 2;
        }
        width = Math.min(width, origin.right - x);
        boxes.push({ x: x - origin.left, y: y - origin.top, w: width, h: height, align: align, lineHeight: line, bullet: bullet, number: number, runs: runs });
        return true;
      };
      var inline = function (element) {
        return Array.from(element.querySelectorAll('*')).every(function (child) {
          var style = getComputedStyle(child);
          return child.localName === 'br' || (child.localName !== 'img' && child.localName !== 'svg' && style.display === 'inline');
        });
      };
      var visit = function (element) {
        var style = getComputedStyle(element);
        if (style.display === 'none' || element.matches('aside.notes')) return;
        if (element.localName === 'svg') { flat.dibujo += 1; return; }
        if (element.localName === 'img') { flat.imagen += 1; return; }
        if (/^(input|select|textarea|progress|meter)$/.test(element.localName)) { flat.control += 1; return; }
        if (style.visibility === 'hidden' || style.opacity === '0') return;
        if (/url\(/.test(style.backgroundImage)) flat.imagen += 1;
        if (!element.textContent.trim()) { Array.from(element.children).forEach(visit); return; }
        if (style.transform !== 'none' || style.rotate !== 'none' || style.writingMode !== 'horizontal-tb' || style.backgroundClip === 'text' || !hex(style.color)) {
          flat.texto += 1;
          return;
        }
        if (inline(element)) {
          if (add(element, Array.from(element.childNodes), true) && picture) {
            hide(element);
            element.querySelectorAll('*').forEach(hide);
            if (style.display === 'list-item') element.style.setProperty('list-style-type', 'none', 'important');
          }
          return;
        }
        Array.from(element.childNodes).forEach(function (node) {
          if (node.nodeType === 1) visit(node);
          else if (node.nodeType === 3 && node.textContent.trim() && add(element, [node], false) && picture) {
            var span = document.createElement('span');
            node.replaceWith(span);
            span.append(node);
            hide(span);
          }
        });
      };
      visit(slide);
      return { boxes: boxes, flat: flat };
    };
    if (picture) {
      // Read first and change after, so the slide is pictured exactly as it was read.
      var chosen = slides[show];
      slides.forEach(function (slide) { if (slide !== chosen) slide.style.setProperty('display', 'none', 'important'); });
      if (chosen) read(chosen);
      return;
    }
    var out = document.createElement('script');
    out.id = nonce;
    out.type = 'application/json';
    out.textContent = JSON.stringify({ slides: slides.map(read) }).replace(/</g, '\\u003c');
    document.documentElement.replaceChildren(out);
  });
}`;
