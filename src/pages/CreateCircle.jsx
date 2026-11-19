import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../services/api';
import { TEXT_MAX } from '../lib/limits';

export default function CreateCircle() {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const data = await api.post('/api/circles', { name, description });
      navigate(`/circles/${data.circle.id}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="page" style={{ maxWidth: '600px' }}>
      <h1 className="page-title">Create a New Circle</h1>
      <p style={{ color: 'var(--text-secondary)', marginBottom: '2rem' }}>
        A circle is a private space for you and your trusted friends or family to share resources.
      </p>

      <form onSubmit={handleSubmit} className="card">
        {error && <div className="alert alert--error" role="alert">{error}</div>}
        
        <div className="form-group">
          <label htmlFor="circle-name">Circle Name</label>
          <input
            id="circle-name"
            maxLength={255}
            value={name}
            onChange={e => setName(e.target.value)} 
            placeholder="e.g. The Inner Circle, Smith Family, etc."
            required 
          />
        </div>

        <div className="form-group">
          <label htmlFor="circle-description">Description</label>
          <textarea
            id="circle-description"
            maxLength={TEXT_MAX}
            value={description} 
            onChange={e => setDescription(e.target.value)} 
            placeholder="What is this circle for? (Optional)"
          />
        </div>

        <div className="modal__actions">
          <button type="button" className="btn btn--secondary" onClick={() => navigate('/')}>Cancel</button>
          <button type="submit" className="btn btn--primary" disabled={loading}>
            {loading ? 'Creating...' : 'Create Circle'}
          </button>
        </div>
      </form>
    </div>
  );
}
