(function () {
  const { fetchJson, saveSession } = window.Marmata;
  const form = document.getElementById('employeeLoginForm');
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

      const username = document.getElementById('employeeUsername')?.value.trim();
      const password = document.getElementById('employeePassword')?.value.trim();

      if (!username || !password) {
        showError('Enter both your username and password to continue.');
        return;
      }

      if (submitButton) {
        submitButton.disabled = true;
      }

      try {
        const result = await fetchJson('/api/auth/employee-login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });

        saveSession({
          kind: 'employee',
          token: result.token,
          id: result.user.id,
          name: result.user.full_name,
          position: result.user.position,
          branch: result.user.branch,
          isAdmin: Boolean(result.user.is_admin),
          role: result.user.role || (result.user.is_admin ? 'admin' : 'employee'),
          permissions: result.user.permissions || [],
          mustChangePassword: Boolean(result.user.must_change_password),
        });

        window.location.href = 'dashboard.html';
      } catch (error) {
        console.error(error);
        if (error && error.isNetworkError) {
          showError(`Cannot reach the server (${error.baseUrl}). Make sure the backend is running and, on mobile, that the app points to your PC's LAN address.`);
        } else if (String(error && error.message).includes('401')) {
          showError('Invalid username or password.');
        } else {
          showError('Login failed. Please try again.');
        }
        if (submitButton) {
          submitButton.disabled = false;
        }
      }
    });
  }
})();
