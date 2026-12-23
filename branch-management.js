(() => {
  'use strict';

  const $ = id => document.getElementById(id);
  const panel = $('branchManagement');
  if (!panel) return;

  let activeRemovalCode = '';

  function setMessage(message, error = false) {
    const target = $('branchManagementMessage');
    if (!target) return;
    target.textContent = message || '';
    target.style.color = error ? '#dc2626' : '';
  }

  async function request(path, options = {}) {
    const auth = window.POS_AUTH;
    if (!auth?.authenticated || !auth.token) throw new Error('Please sign in again.');
    const response = await fetch((auth.apiBase || '') + '/api/auth' + path, {
      ...options,
      headers: {
        Authorization: 'Bearer ' + auth.token,
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Branch operation failed.');
    return data;
  }

  function addCodeLine(parent, label, value) {
    const line = document.createElement('p');
    const strong = document.createElement('strong');
    strong.textContent = label + ': ';
    const code = document.createElement('code');
    code.textContent = value;
    line.append(strong, code);
    parent.appendChild(line);
  }

  async function loadInvitations(businessId) {
    const list = $('branchInviteList');
    list.textContent = 'Loading invitations...';
    const data = await request('/businesses/' + encodeURIComponent(businessId) + '/invitations');
    list.replaceChildren();
    if (!data.invitations?.length) {
      list.textContent = 'No invitations have been created yet.';
      return;
    }
    data.invitations.forEach(invite => {
      const row = document.createElement('div');
      row.style.cssText = 'padding:8px 0;border-bottom:1px solid var(--line,#e5e7eb);overflow-wrap:anywhere';
      const id = document.createElement('div');
      id.textContent = 'ID: ' + invite.id;
      const status = document.createElement('strong');
      status.textContent = 'Status: ' + invite.status;
      const created = document.createElement('small');
      created.textContent = 'Created: ' + new Date(invite.created_at).toLocaleString();
      row.append(id, status, document.createElement('br'), created);
      list.appendChild(row);
      if (invite.status === 'pending') $('cancelInviteId').value = invite.id;
    });
  }

  function populateBranches(auth) {
    const select = $('archiveBranchSelect');
    if (!select) return;
    select.replaceChildren();
    const branches = (auth.shops || []).filter(shop =>
      shop.business_id === auth.businessId
    );
    branches.forEach(shop => {
      const option = document.createElement('option');
      option.value = shop.shop_id;
      option.textContent = shop.shop_name + (shop.shop_id === auth.shopId ? ' (current branch)' : '');
      select.appendChild(option);
    });
  }

  async function refreshPanel() {
    const auth = window.POS_AUTH;
    if (!auth?.authenticated) {
      panel.hidden = true;
      return;
    }
    const isManager = ['owner', 'manager'].includes(auth.role);
    const isLinked = Boolean(auth.businessId);
    panel.hidden = !isManager;
    if (!isManager) return;

    $('branchManageCreate').hidden = !isLinked;
    $('branchManageRedeem').hidden = isLinked;
    $('branchManageRemove').hidden = !isLinked;

    if (isLinked) {
      try {
        await loadInvitations(auth.businessId);
        populateBranches(auth);
      } catch (error) {
        setMessage(error.message, true);
      }
    }
  }

  $('createBranchInvite').addEventListener('click', async () => {
    const auth = window.POS_AUTH;
    const result = $('branchInviteResult');
    result.textContent = 'Creating invitation...';
    try {
      const data = await request('/businesses/' + encodeURIComponent(auth.businessId) + '/invitations', {
        method: 'POST',
        body: JSON.stringify({})
      });
      result.replaceChildren();
      addCodeLine(result, 'Invitation code', data.invitationCode);
      addCodeLine(result, 'Cancellation code (keep separately)', data.cancellationCode);
      addCodeLine(result, 'Invitation ID', data.invitation.id);
      const note = document.createElement('p');
      note.textContent = 'The invitation code does not expire. It works once. Save both codes now; they will not be shown again.';
      result.appendChild(note);
      await loadInvitations(auth.businessId);
      setMessage('Invitation created. Share the invitation code with the owner/manager of the unlinked branch.');
    } catch (error) {
      result.textContent = error.message;
      setMessage(error.message, true);
    }
  });

  $('cancelBranchInvite').addEventListener('click', async () => {
    try {
      const invitationId = $('cancelInviteId').value.trim();
      const cancellationCode = $('cancelInviteCode').value.trim();
      await request('/invitations/cancel', {
        method: 'POST',
        body: JSON.stringify({ invitationId, cancellationCode })
      });
      $('cancelInviteCode').value = '';
      setMessage('Unused invitation cancelled. Its invitation code can no longer be redeemed.');
      await loadInvitations(window.POS_AUTH.businessId);
    } catch (error) {
      setMessage(error.message, true);
    }
  });

  $('redeemBranchInvite').addEventListener('click', async () => {
    try {
      const invitationCode = $('redeemBranchCode').value.trim();
      await request('/invitations/redeem', {
        method: 'POST',
        body: JSON.stringify({ invitationCode, shopId: window.POS_AUTH.shopId })
      });
      $('redeemBranchCode').value = '';
      setMessage('Branch connected. Refreshing your business access...');
      window.location.reload();
    } catch (error) {
      setMessage(error.message, true);
    }
  });

  $('generateBranchRemovalCode').addEventListener('click', async () => {
    try {
      const auth = window.POS_AUTH;
      const shopId = $('archiveBranchSelect').value;
      const data = await request(
        '/businesses/' + encodeURIComponent(auth.businessId) + '/branches/' + encodeURIComponent(shopId) + '/removal-code',
        { method: 'POST', body: JSON.stringify({}) }
      );
      activeRemovalCode = data.removalCode;
      $('branchRemovalCodeResult').textContent =
        'One-time removal code: ' + data.removalCode +
        '. It expires in ' + data.expiresInMinutes + ' minutes. Copy it and enter it below.';
      $('confirmBranchRemovalCode').value = '';
      setMessage('Removal code generated. Nothing has been archived yet.');
    } catch (error) {
      activeRemovalCode = '';
      setMessage(error.message, true);
    }
  });

  $('archiveBranchButton').addEventListener('click', async () => {
    try {
      const auth = window.POS_AUTH;
      const shopId = $('archiveBranchSelect').value;
      const removalCode = $('confirmBranchRemovalCode').value.trim();
      if (!removalCode || removalCode !== activeRemovalCode) {
        throw new Error('Enter the exact one-time removal code generated for this branch.');
      }
      const data = await request(
        '/businesses/' + encodeURIComponent(auth.businessId) + '/branches/' + encodeURIComponent(shopId) + '/remove',
        { method: 'POST', body: JSON.stringify({ removalCode }) }
      );
      activeRemovalCode = '';
      $('confirmBranchRemovalCode').value = '';
      $('branchRemovalCodeResult').textContent = '';
      setMessage(data.message);
      window.location.reload();
    } catch (error) {
      setMessage(error.message, true);
    }
  });

  document.addEventListener('pos:authenticated', refreshPanel);
  document.addEventListener('pos:session-ready', refreshPanel);
  document.addEventListener('pos:shop-changed', refreshPanel);
  refreshPanel();
})();
