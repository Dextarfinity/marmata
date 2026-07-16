(function () {
  const { getMemberId, fetchJson, saveSession } = window.Marmata;
  const form = document.getElementById('memberLoginForm');
  const errorBox = document.querySelector('[data-auth-error]');
  const submitButton = form ? form.querySelector('[type="submit"]') : null;

  function showError(message) {
    if (!errorBox) {
      return;
    }
    errorBox.textContent = message;
    errorBox.classList.add('visible');
  }

  function clearError() {
    if (!errorBox) {
      return;
    }
    errorBox.textContent = '';
    errorBox.classList.remove('visible');
  }

  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      clearError();

      const memberId = document.getElementById('memberId')?.value.trim();
      const password = document.getElementById('memberPassword')?.value.trim();

      if (!memberId || !password) {
        showError('Enter both your member ID and password to continue.');
        return;
      }

      if (submitButton) {
        submitButton.disabled = true;
      }

      try {
        const result = await fetchJson('/api/auth/member-login', {
          method: 'POST',
          body: JSON.stringify({ member_id: Number(memberId), password }),
        });

        saveSession({
          kind: 'member',
          role: 'member',
          token: result.token,
          id: result.member.id,
          name: result.member.full_name,
          mustSetPassword: !!result.must_set_password,
        });

        window.location.href = `member-portal.html?memberId=${encodeURIComponent(memberId)}`;
      } catch (error) {
        console.error(error);
        if (error && error.isNetworkError) {
          showError(`Cannot reach the server (${error.baseUrl}). Make sure the backend is running and, on mobile, that the app points to your PC's LAN address.`);
        } else if (String(error && error.message).includes('401')) {
          showError('Invalid member ID or password.');
        } else {
          showError('Login failed. Please try again.');
        }
        if (submitButton) {
          submitButton.disabled = false;
        }
      }
    });
  }

  const existingMemberId = getMemberId();
  if (existingMemberId) {
    const field = document.getElementById('memberId');
    if (field) {
      field.value = existingMemberId;
    }
  }
})();
