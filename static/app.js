async function postJson(url, data) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(data || {})
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || 'Request failed');
  return body;
}

async function getJson(url) {
  const res = await fetch(url, { credentials: 'include' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || 'Request failed');
  return body;
}

// Logout
const logoutBtn = document.querySelector('[data-logout]');
if (logoutBtn) {
  logoutBtn.addEventListener('click', async (e) => {
    e.preventDefault();
    await postJson('/api/auth/logout', {});
    window.location = '/';
  });
}

// Login
const loginForm = document.getElementById('loginForm');
if (loginForm) {
  const loginMsg = document.getElementById('loginMsg');
  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    loginMsg.textContent = '';
    const form = Object.fromEntries(new FormData(loginForm).entries());
    try {
      await postJson('/api/auth/login', form);
      window.location = '/dashboard';
    } catch (err) {
      loginMsg.textContent = err.message;
    }
  });
}

// Register
const registerForm = document.getElementById('registerForm');
if (registerForm) {
  const registerMsg = document.getElementById('registerMsg');
  registerForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    registerMsg.textContent = '';
    const form = Object.fromEntries(new FormData(registerForm).entries());
    try {
      await postJson('/api/auth/register', form);
      registerMsg.textContent = 'Registered. You can now login.';
      registerForm.reset();
    } catch (err) {
      registerMsg.textContent = err.message;
    }
  });
}

// Agent verification
const verifyForm = document.getElementById('verifyForm');
if (verifyForm) {
  const verifyMsg = document.getElementById('verifyMsg');
  const fileInput = verifyForm.querySelector('input[name="documents"]');
  const previewContainer = document.getElementById('selectedFilesPreview');
  
  // Show file preview when files are selected
  if (fileInput && previewContainer) {
    fileInput.addEventListener('change', (e) => {
      previewContainer.innerHTML = '';
      const files = Array.from(e.target.files);
      
      files.forEach((file, index) => {
        const fileTag = document.createElement('span');
        fileTag.className = 'tag';
        fileTag.style.display = 'inline-flex';
        fileTag.style.alignItems = 'center';
        fileTag.style.gap = '4px';
        fileTag.innerHTML = `📎 ${file.name} (${(file.size / 1024).toFixed(1)} KB)`;
        previewContainer.appendChild(fileTag);
      });
    });
  }
  
  verifyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    verifyMsg.textContent = 'Uploading files...';
    verifyMsg.style.color = '#667eea';
    
    const formData = new FormData(verifyForm);
    
    try {
      const res = await fetch('/api/agent/verification', {
        method: 'POST',
        credentials: 'include',
        body: formData
      });
      
      const body = await res.json().catch(() => ({}));
      
      if (!res.ok) {
        throw new Error(body.message || 'Upload failed');
      }
      
      verifyMsg.textContent = 'Submitted for review';
      verifyMsg.style.color = '#10b981';
      previewContainer.innerHTML = '';
      verifyForm.reset();
    } catch (err) {
      verifyMsg.textContent = err.message;
      verifyMsg.style.color = '#ff4444';
    }
  });
}

// Property creation
const propertyForm = document.getElementById('propertyForm');
if (propertyForm) {
  const propertyMsg = document.getElementById('propertyMsg');
  propertyForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    propertyMsg.textContent = '';
    const form = Object.fromEntries(new FormData(propertyForm).entries());
    try {
      const result = await postJson('/api/properties', form);
      propertyMsg.textContent = 'Property created with ID: ' + result.id;
      propertyForm.reset();
    } catch (err) {
      propertyMsg.textContent = err.message;
    }
  });
}

// Property dropdown for room creation
const propertySelect = document.getElementById('propertySelect');
const refreshProperties = document.getElementById('refreshProperties');
const photoInput = document.getElementById('photoInput');
const photoPreviewContainer = document.getElementById('photoPreviewContainer');

// Image preview handler
if (photoInput) {
  photoInput.addEventListener('change', function() {
    photoPreviewContainer.innerHTML = '';
    const files = this.files;
    
    if (files.length === 0) {
      return;
    }
    
    Array.from(files).forEach(file => {
      // Create file reader
      const reader = new FileReader();
      
      reader.onload = function(e) {
        const previewDiv = document.createElement('div');
        previewDiv.style.cssText = 'position:relative; width:100%; padding-top:100%; background:#f0f0f0; border-radius:8px; overflow:hidden;';
        
        const img = document.createElement('img');
        img.src = e.target.result;
        img.style.cssText = 'position:absolute; top:0; left:0; width:100%; height:100%; object-fit:cover;';
        
        const label = document.createElement('div');
        label.style.cssText = 'position:absolute; top:0; left:0; width:100%; height:100%; background:rgba(0,0,0,0.7); color:#fff; display:flex; align-items:center; justify-content:center; font-size:12px; padding:4px; text-align:center; opacity:0; transition:opacity 0.3s;';
        label.textContent = file.name;
        
        previewDiv.appendChild(img);
        previewDiv.appendChild(label);
        
        previewDiv.addEventListener('mouseover', () => {
          label.style.opacity = '1';
        });
        previewDiv.addEventListener('mouseout', () => {
          label.style.opacity = '0';
        });
        
        photoPreviewContainer.appendChild(previewDiv);
      };
      
      reader.readAsDataURL(file);
    });
  });
}

async function loadPropertiesForSelect() {
  try {
    const body = await getJson('/api/properties');
    const properties = body.properties || [];
    propertySelect.innerHTML = '<option value="">-- Select a property --</option>';
    
    if (properties.length === 0) {
      propertySelect.innerHTML += '<option disabled>No properties found. Create one first!</option>';
      return;
    }

    properties.forEach(prop => {
      const option = document.createElement('option');
      option.value = prop.id;
      option.textContent = `${prop.name} (${prop.location || 'No location'})`;
      propertySelect.appendChild(option);
    });
  } catch (err) {
    propertySelect.innerHTML += `<option disabled>Error loading properties: ${err.message}</option>`;
  }
}

if (propertySelect) {
  loadPropertiesForSelect();
}

if (refreshProperties) {
  refreshProperties.addEventListener('click', loadPropertiesForSelect);
}

// Room creation
const roomForm = document.getElementById('roomForm');
if (roomForm) {
  const roomMsg = document.getElementById('roomMsg');
  roomForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    roomMsg.textContent = '';
    const propId = document.getElementById('propertySelect').value;
    if (!propId) {
      roomMsg.textContent = 'Property required';
      return;
    }
    try {
      // Use FormData for file upload
      const formData = new FormData(roomForm);
      formData.delete('property_id');
      
      const res = await fetch(`/api/properties/${propId}/rooms`, {
        method: 'POST',
        credentials: 'include',
        body: formData
      });
      
      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.message || 'Failed to add room');
      }
      
      const result = await res.json();
      roomMsg.textContent = 'Room added with ID: ' + result.id;
      roomForm.reset();
      loadPropertiesForSelect();
    } catch (err) {
      roomMsg.textContent = err.message;
    }
  });
}

// Search rooms
const searchForm = document.getElementById('searchForm');
if (searchForm) {
  const searchResults = document.getElementById('searchResults');
  searchForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    searchResults.textContent = 'Loading...';
    const params = new URLSearchParams(new FormData(searchForm)).toString();
    try {
      const body = await getJson('/api/search/rooms?' + params);
      searchResults.textContent = JSON.stringify(body.rooms, null, 2);
    } catch (err) {
      searchResults.textContent = err.message;
    }
  });
}

// Favorites and saved searches
const favBtn = document.getElementById('loadFavorites');
if (favBtn) {
  const favContainer = document.getElementById('favContainer');
  const favMsg = document.getElementById('favMsg');
  favBtn.addEventListener('click', async () => {
    favMsg.textContent = 'Loading...';
    favContainer.innerHTML = '';
    try {
      const body = await getJson('/api/favorites');
      favMsg.textContent = '';
      const favorites = body.favorites || [];
      
      if (favorites.length === 0) {
        favMsg.textContent = 'No favorites yet. Add some from listings!';
        return;
      }

      favorites.forEach(room => {
        const card = document.createElement('div');
        card.className = 'card';
        
        // Parse photos safely
        let photos = [];
        try {
          if (room.photos && typeof room.photos === 'string') {
            photos = JSON.parse(room.photos);
          } else if (Array.isArray(room.photos)) {
            photos = room.photos;
          }
        } catch (e) {
          photos = [];
        }

        // Filter valid URLs
        const validPhoto = photos.find(p => p && typeof p === 'string' && (p.startsWith('http://') || p.startsWith('https://')));

        // Create image element
        const imgContainer = document.createElement('div');
        imgContainer.style.cssText = 'width:100%; height:150px; border-radius:8px; margin-bottom:8px; background:#f0f0f0; display:flex; align-items:center; justify-content:center; overflow:hidden;';
        
        if (validPhoto) {
          const img = document.createElement('img');
          img.src = validPhoto;
          img.style.cssText = 'width:100%; height:100%; object-fit:cover; border-radius:8px;';
          img.crossOrigin = 'anonymous';
          img.onload = function() {
            imgContainer.innerHTML = '';
            imgContainer.appendChild(this);
          };
          img.onerror = function() {
            imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">Image failed to load</div>';
          };
          // Fallback if image takes too long
          setTimeout(() => {
            if (imgContainer.querySelector('img') === img) {
              imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">Image timeout</div>';
            }
          }, 5000);
          imgContainer.appendChild(img);
        } else {
          imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">No image</div>';
        }

        // Build card content
        const contentDiv = document.createElement('div');
        contentDiv.innerHTML = `
          <h4 style="margin:0 0 4px 0; font-size:14px;">${room.name}</h4>
          <p class="muted" style="margin:0 0 8px 0; font-size:12px;">${room.property_name || ''} · ${room.location || ''}</p>
          <div class="pill-row" style="gap:4px; margin-bottom:8px;">
            <span class="pill" style="font-size:11px;">Rs ${room.rent}/mo</span>
            <span class="pill" style="font-size:11px;">${room.room_type || 'room'}</span>
          </div>
          <div style="display: grid; gap: 6px;">
            <button class="btn" style="font-size:12px; padding:6px;" onclick="viewRoom(${room.id})">View</button>
            <button class="btn" style="background:#ff4444; border-color:#ff4444; font-size:12px; padding:6px;" onclick="removeFav(${room.id})">Remove</button>
          </div>
        `;

        card.appendChild(imgContainer);
        card.appendChild(contentDiv);
        favContainer.appendChild(card);
      });
    } catch (err) {
      favMsg.textContent = 'Error: ' + err.message;
    }
  });
}

window.removeFav = async function(roomId) {
  try {
    await fetch(`/api/rooms/${roomId}/favorite`, { method: 'DELETE', credentials: 'include' });
    alert('Removed from favorites');
    document.getElementById('loadFavorites').click();
  } catch (err) {
    alert('Error: ' + err.message);
  }
};

window.viewRoom = function(roomId) {
  window.location.href = `/listing/${roomId}`;
};

// Agent listings
const loadAgentListings = document.getElementById('loadAgentListings');
if (loadAgentListings) {
  const agentListingsContainer = document.getElementById('agentListingsContainer');
  const agentListingsMsg = document.getElementById('agentListingsMsg');
  loadAgentListings.addEventListener('click', async () => {
    agentListingsMsg.textContent = 'Loading...';
    agentListingsContainer.innerHTML = '';
    try {
      const body = await getJson('/api/rooms');
      agentListingsMsg.textContent = '';
      const listings = body.rooms || [];
      
      if (listings.length === 0) {
        agentListingsMsg.textContent = 'No listings yet. Create one to get started!';
        return;
      }

      listings.forEach(room => {
        const card = document.createElement('div');
        card.className = 'card';
        
        // Parse photos safely
        let photos = [];
        try {
          if (room.photos && typeof room.photos === 'string') {
            photos = JSON.parse(room.photos);
          } else if (Array.isArray(room.photos)) {
            photos = room.photos;
          }
        } catch (e) {
          photos = [];
        }

        // Filter valid URLs
        const validPhoto = photos.find(p => p && typeof p === 'string' && (p.startsWith('http://') || p.startsWith('https://')));

        // Create image element
        const imgContainer = document.createElement('div');
        imgContainer.style.cssText = 'width:100%; height:150px; border-radius:8px; margin-bottom:8px; background:#f0f0f0; display:flex; align-items:center; justify-content:center; overflow:hidden;';
        
        if (validPhoto) {
          const img = document.createElement('img');
          img.src = validPhoto;
          img.style.cssText = 'width:100%; height:100%; object-fit:cover; border-radius:8px;';
          img.crossOrigin = 'anonymous';
          img.onload = function() {
            imgContainer.innerHTML = '';
            imgContainer.appendChild(this);
          };
          img.onerror = function() {
            imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">Image failed to load</div>';
          };
          // Fallback if image takes too long
          setTimeout(() => {
            if (imgContainer.querySelector('img') === img) {
              imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">Image timeout</div>';
            }
          }, 5000);
          imgContainer.appendChild(img);
        } else {
          imgContainer.innerHTML = '<div style="color:#999; font-size:12px;">No image</div>';
        }

        // Build card content
        const contentDiv = document.createElement('div');
        contentDiv.innerHTML = `
          <h4 style="margin:0 0 4px 0; font-size:14px;">${room.name}</h4>
          <p class="muted" style="margin:0 0 8px 0; font-size:12px;">${room.property_name || ''}</p>
          <div class="pill-row" style="gap:4px; margin-bottom:8px;">
            <span class="pill" style="font-size:11px;">Rs ${room.rent}/mo</span>
            <span class="pill" style="font-size:11px;">${room.room_type || 'room'}</span>
            <span class="pill" style="font-size:11px;">${room.status}</span>
          </div>
          <div style="display: grid; gap: 6px;">
            <button class="btn" style="font-size:12px; padding:6px;" onclick="editListing(${room.id})">Edit</button>
            <button class="btn" style="background:#ff4444; border-color:#ff4444; font-size:12px; padding:6px;" onclick="removeAgentListing(${room.id})">Delete</button>
          </div>
        `;

        card.appendChild(imgContainer);
        card.appendChild(contentDiv);
        agentListingsContainer.appendChild(card);
      });
    } catch (err) {
      agentListingsMsg.textContent = 'Error: ' + err.message;
    }
  });
}

window.removeAgentListing = async function(roomId) {
  if (!confirm('Are you sure you want to delete this listing?')) return;
  try {
    await fetch(`/api/rooms/${roomId}`, { method: 'DELETE', credentials: 'include' });
    alert('Listing deleted successfully');
    document.getElementById('loadAgentListings').click();
  } catch (err) {
    alert('Error: ' + err.message);
  }
};

window.editListing = function(roomId) {
  alert('Edit feature coming soon for room ID: ' + roomId);
};
if (savedBtn) {
  const savedResults = document.getElementById('savedResults');
  savedBtn.addEventListener('click', async () => {
    savedResults.textContent = 'Loading...';
    try {
      const body = await getJson('/api/saved-searches');
      savedResults.textContent = JSON.stringify(body.saved_searches || [], null, 2);
    } catch (err) {
      savedResults.textContent = err.message;
    }
  });
}

// Conversations
const convoForm = document.getElementById('conversationForm');
if (convoForm) {
  const convoMsg = document.getElementById('conversationMsg');
  convoForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    convoMsg.textContent = '';
    const form = Object.fromEntries(new FormData(convoForm).entries());
    try {
      await postJson('/api/messages/conversations', form);
      convoMsg.textContent = 'Conversation created/reused';
    } catch (err) {
      convoMsg.textContent = err.message;
    }
  });
}

const loadConvos = document.getElementById('loadConvos');
if (loadConvos) {
  const convoResults = document.getElementById('convoResults');
  loadConvos.addEventListener('click', async () => {
    convoResults.textContent = 'Loading...';
    try {
      const body = await getJson('/api/messages/conversations');
      convoResults.textContent = JSON.stringify(body.conversations || [], null, 2);
    } catch (err) {
      convoResults.textContent = err.message;
    }
  });
}

// Reservations
const reservationForm = document.getElementById('reservationForm');
if (reservationForm) {
  const reservationMsg = document.getElementById('reservationMsg');
  reservationForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    reservationMsg.textContent = '';
    const form = Object.fromEntries(new FormData(reservationForm).entries());
    try {
      await postJson('/api/reservations', form);
      reservationMsg.textContent = 'Reservation created (pending)';
    } catch (err) {
      reservationMsg.textContent = err.message;
    }
  });
}

const loadReservations = document.getElementById('loadReservations');
if (loadReservations) {
  const reservationResults = document.getElementById('reservationResults');
  loadReservations.addEventListener('click', async () => {
    reservationResults.textContent = 'Loading...';
    try {
      const body = await getJson('/api/reservations');
      reservationResults.textContent = JSON.stringify(body.reservations || [], null, 2);
    } catch (err) {
      reservationResults.textContent = err.message;
    }
  });
}

// Admin pending agents
const loadPending = document.getElementById('loadPending');
if (loadPending) {
  const pendingAgents = document.getElementById('pendingAgents');
  const pendingMsg = document.getElementById('pendingMsg');
  loadPending.addEventListener('click', async () => {
    pendingMsg.textContent = 'Loading...';
    pendingAgents.innerHTML = '';
    try {
      const body = await getJson('/api/admin/pending-agents');
      pendingMsg.textContent = '';
      const agents = body.agents || [];
      
      if (agents.length === 0) {
        pendingMsg.textContent = 'No pending agent verifications.';
        return;
      }

      agents.forEach(agent => {
        const card = document.createElement('div');
        card.className = 'card';
        card.innerHTML = `
          <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 12px;">
            <div>
              <h4 style="margin: 0 0 4px 0;">${agent.name || 'Unknown'}</h4>
              <p class="muted" style="margin: 0; font-size: 12px;">${agent.email}</p>
            </div>
            <span class="pill" style="background:#FFA500; color:#fff;">Pending</span>
          </div>
          <hr style="margin: 12px 0; border: none; border-top: 1px solid #e2e8f0;">
          <div style="margin-bottom: 12px;">
            <p style="margin: 0 0 4px 0;"><strong>National ID:</strong></p>
            <p class="muted" style="margin: 0; font-size: 12px;">${agent.national_id || 'Not provided'}</p>
          </div>
          ${agent.document_url ? `<div style="margin-bottom: 12px;">
            <p style="margin: 0 0 4px 0;"><strong>Document:</strong></p>
            <p class="muted" style="margin: 0; font-size: 12px;"><a href="${agent.document_url}" target="_blank" style="color: #2196F3; text-decoration: underline;">View document</a></p>
          </div>` : ''}
          ${agent.verification_note ? `<div style="margin-bottom: 12px;">
            <p style="margin: 0 0 4px 0;"><strong>Note:</strong></p>
            <p class="muted" style="margin: 0; font-size: 12px;">${agent.verification_note}</p>
          </div>` : ''}
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 16px;">
            <button class="btn" style="background:#4CAF50; border-color:#4CAF50;" data-approve="${agent.id}">✓ Approve</button>
            <button class="btn" style="background:#f44336; border-color:#f44336;" data-reject="${agent.id}">✕ Reject</button>
          </div>
        `;
        pendingAgents.appendChild(card);
      });
    } catch (err) {
      pendingMsg.textContent = 'Error: ' + err.message;
    }
  });

  pendingAgents?.addEventListener('click', async (e) => {
    const approveId = e.target.getAttribute('data-approve');
    const rejectId = e.target.getAttribute('data-reject');
    if (!approveId && !rejectId) return;
    
    const id = approveId || rejectId;
    const action = approveId ? 'approve' : 'reject';
    
    if (!confirm(`Are you sure you want to ${action} this agent?`)) return;

    try {
      const res = await fetch(`/api/admin/agents/${id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({})
      });
      
      if (!res.ok) throw new Error('Failed to update agent status');
      alert(`Agent ${action}ed successfully`);
      loadPending.click();
    } catch (err) {
      pendingMsg.textContent = 'Error: ' + err.message;
    }
  });
}
