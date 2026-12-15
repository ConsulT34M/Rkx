window.privacyPolicy = (() => {
  const articleHash = /^contents\d{2}$/;

  function scrollToId(id, behavior) {
    const target = document.getElementById(id);
    if (target) target.scrollIntoView({ behavior, block: 'start' });
  }

  // showView() starts a smooth scroll to the top; an instant scroll right after it cancels that animation.
  function openFromHash(hash) {
    if (!articleHash.test(hash) || !document.getElementById(hash)) return false;
    if (state.view !== 'privacy') showView('privacy', { updateHistory: false });
    scrollToId(hash, 'instant');
    return true;
  }

  document.addEventListener('click', event => {
    const link = event.target.closest('#view-privacy a[href^="#"]');
    if (!link) return;
    const id = link.getAttribute('href').slice(1);
    if (link.hasAttribute('data-privacy-toc')) {
      event.preventDefault();
      history.replaceState({ view: 'privacy' }, '', '#privacy');
      scrollToId('privacyToc', 'smooth');
    } else if (articleHash.test(id)) {
      event.preventDefault();
      if (location.hash !== `#${id}`) history.pushState({ view: 'privacy' }, '', `#${id}`);
      scrollToId(id, 'smooth');
    }
  });

  return { openFromHash };
})();
