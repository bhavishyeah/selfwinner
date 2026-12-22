import React, { useEffect, useState } from 'react';
import { User, Purchase } from '../types';
import { getPurchases } from '../services/paymentService';
import { getUserProfile, updateUserProfile } from '../services/authService';
import { getRecentlyViewed } from '../services/notesService';
import { useNavigate } from 'react-router-dom';

interface DashboardProps {
    user: User;
    setUser: (u: User) => void;
}

interface LibraryNote {
    id: string;
    title: string;
    subject?: string;
}

const Dashboard: React.FC<DashboardProps> = ({ user, setUser }) => {
    const navigate = useNavigate();
    const [purchases, setPurchases] = useState<Purchase[]>([]);
    const [recent, setRecent] = useState<LibraryNote[]>([]);
    const [editMode, setEditMode] = useState(false);
    const [saveError, setSaveError] = useState('');
    const stored: any = user.profile || {};

    // Form state (hobbies are edited as comma separated text and sent as an array)
    const [profile, setProfile] = useState({
        college: stored.college || '',
        course: stored.course || '',
        semester: stored.semester || '',
        hobbies: Array.isArray(stored.hobbies) ? stored.hobbies.join(', ') : '',
        language: stored.language || 'English',
        gender: stored.gender || '',
        personality: stored.personality || ''
    });

    useEffect(() => {
        const load = async () => {
            const [p, saved, viewed] = await Promise.all([getPurchases(), getUserProfile(), getRecentlyViewed().catch(() => [])]);
            setPurchases(p as unknown as Purchase[]);
            setRecent((viewed || []).map((n: any) => ({ id: n.id || n._id, title: n.title, subject: n.subject })));
            if (saved) {
                setProfile({
                    college: saved.college || '',
                    course: saved.course || '',
                    semester: saved.semester || '',
                    hobbies: Array.isArray(saved.hobbies) ? saved.hobbies.join(', ') : '',
                    language: saved.language || 'English',
                    gender: saved.gender || '',
                    personality: saved.personality || ''
                });
                setUser({ ...user, profile: saved as any });
            }
        };
        load();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [user.id]);

    const handleSaveProfile = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaveError('');
        try {
            const saved = await updateUserProfile({
                college: profile.college,
                course: profile.course,
                semester: profile.semester,
                hobbies: profile.hobbies.split(',').map(h => h.trim()).filter(Boolean),
                language: profile.language || undefined,
                gender: profile.gender ? profile.gender.toLowerCase() : undefined,
                personality: profile.personality || undefined
            });
            if (saved) setUser({ ...user, profile: saved as any });
            setEditMode(false);
        } catch {
            setSaveError('Failed to save profile. Please try again.');
        }
    };

    // Notes the user owns: direct note purchases plus the notes inside purchased bundles (no duplicates)
    const purchasedNotes: LibraryNote[] = [];
    const seen = new Set<string>();
    const addNote = (n: any) => {
        const id = n && (n.id || n._id);
        if (!id || seen.has(id)) return;
        seen.add(id);
        purchasedNotes.push({ id, title: n.title, subject: n.subject });
    };
    purchases.forEach(p => {
        if (p.itemType === 'note') addNote(p.itemId);
        else if (p.itemType === 'bundle') (p.itemId?.notes || []).forEach(addNote);
    });
    const renderRows = (notes: LibraryNote[]) => (
        <div className="space-y-4">
            {notes.map(note => (
                <div key={note.id} className="flex items-center justify-between p-5 bg-white border border-gray-100 rounded-xl hover:shadow-md hover:border-blue-100 transition-all duration-300 group">
                    <div className="flex items-center space-x-5">
                        <div className="w-12 h-12 bg-red-50 text-red-500 rounded-xl flex items-center justify-center text-lg group-hover:bg-red-100 transition-colors">
                            <i className="fas fa-file-pdf"></i>
                        </div>
                        <div>
                            <h4 className="font-bold text-gray-900 group-hover:text-primary transition-colors">{note.title}</h4>
                            <p className="text-xs text-gray-500 font-medium">{note.subject}</p>
                        </div>
                    </div>
                    <button
                        onClick={() => navigate(`/notes/${note.id}`)}
                        className="bg-primary text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-primary-dark shadow-sm shadow-blue-500/20"
                    >
                        Open
                    </button>
                </div>
            ))}
        </div>
    );
    const recentCard = (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8">
            <h2 className="text-xl font-bold text-gray-900 mb-6 flex items-center">
                <i className="fas fa-clock text-primary mr-3"></i> Recently viewed
            </h2>
            {renderRows(recent)}
        </div>
    );
    return (
        <div className="max-w-7xl mx-auto px-4 py-12">
            <h1 className="text-3xl font-bold text-gray-900 mb-8">Student Dashboard</h1>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
                {/* Profile Section */}
                <div className="lg:col-span-1">
                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-6 sticky top-24">
                        <div className="flex justify-between items-center mb-6">
                            <h2 className="text-xl font-bold text-gray-800">My Profile</h2>
                            <button 
                                onClick={() => setEditMode(!editMode)}
                                className="text-sm font-medium text-primary hover:text-primary-dark transition-colors"
                            >
                                {editMode ? 'Cancel' : 'Edit'}
                            </button>
                        </div>

                        {editMode ? (
                            <form onSubmit={handleSaveProfile} className="space-y-4">
                                <div>
                                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">College</label>
                                    <input type="text" className="w-full border-gray-200 rounded-lg p-2.5 text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-primary focus:outline-none" value={profile.college} onChange={e => setProfile({...profile, college: e.target.value})} required />
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                    <div>
                                        <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Course</label>
                                        <input type="text" className="w-full border-gray-200 rounded-lg p-2.5 text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-primary focus:outline-none" value={profile.course} onChange={e => setProfile({...profile, course: e.target.value})} />
                                    </div>
                                    <div>
                                        <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Semester</label>
                                        <select className="w-full border-gray-200 rounded-lg p-2.5 text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-primary focus:outline-none" value={profile.semester} onChange={e => setProfile({...profile, semester: e.target.value})}>
                                            <option value="">Select</option>
                                            {[1,2,3,4,5,6,7,8].map(s => <option key={s} value={s}>{s}</option>)}
                                        </select>
                                    </div>
                                </div>
                                <div>
                                    <label className="block text-xs font-bold text-gray-500 uppercase mb-1">Hobbies</label>
                                    <input type="text" className="w-full border-gray-200 rounded-lg p-2.5 text-sm bg-gray-50 focus:bg-white focus:ring-2 focus:ring-primary focus:outline-none" value={profile.hobbies} onChange={e => setProfile({...profile, hobbies: e.target.value})} />
                                </div>
                                {saveError && <p className="text-sm text-rose-600">{saveError}</p>}
                                <button type="submit" className="w-full bg-primary text-white py-2.5 rounded-lg text-sm font-bold hover:bg-primary-dark transition-colors mt-2">Save Profile</button>
                            </form>
                        ) : (
                            <div className="space-y-6">
                                <div className="flex items-center space-x-4">
                                    <div className="w-16 h-16 bg-gradient-to-br from-primary to-blue-600 rounded-full flex items-center justify-center text-white text-2xl shadow-lg shadow-blue-500/30">
                                        <i className="fas fa-user-graduate"></i>
                                    </div>
                                    <div className="overflow-hidden">
                                        <div className="font-bold text-gray-900 truncate" title={user.email}>{user.email}</div>
                                        <div className="text-xs text-gray-500 uppercase tracking-wide">Student Account</div>
                                    </div>
                                </div>
                                <div className="border-t border-gray-100 pt-6 space-y-4 text-sm">
                                    <div className="flex justify-between items-center"><span className="text-gray-500">College</span> <span className="font-semibold text-gray-900">{profile.college || 'Not set'}</span></div>
                                    <div className="flex justify-between items-center"><span className="text-gray-500">Course</span> <span className="font-semibold text-gray-900">{profile.course || 'Not set'}</span></div>
                                    <div className="flex justify-between items-center"><span className="text-gray-500">Semester</span> <span className="font-semibold text-gray-900">{profile.semester || '-'}</span></div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {/* Purchases Section */}
                <div className="lg:col-span-2">
                    <div className="bg-white rounded-2xl shadow-sm border border-gray-100 p-8">
                        <h2 className="text-xl font-bold text-gray-900 mb-6 flex items-center">
                            {purchasedNotes.length === 0 && recent.length > 0
                                ? <><i className="fas fa-clock text-primary mr-3"></i> Recently viewed</>
                                : <><i className="fas fa-book text-primary mr-3"></i> My Library</>}
                        </h2>
                        
                        {purchasedNotes.length === 0 && recent.length > 0 ? (
                            renderRows(recent)
                        ) : purchasedNotes.length === 0 ? (
                            <div className="text-center py-12 bg-gray-50 rounded-xl border border-dashed border-gray-200">
                                <div className="text-gray-300 text-4xl mb-3"><i className="fas fa-folder-open"></i></div>
                                <p className="text-gray-500 mb-4 font-medium">Your library is empty.</p>
                                <button onClick={() => navigate('/')} className="bg-white border border-gray-300 text-gray-700 px-5 py-2 rounded-lg text-sm font-bold hover:border-primary hover:text-primary transition-colors">
                                    Browse Marketplace
                                </button>
                            </div>
                        ) : (
                            renderRows(purchasedNotes)
                        )}
                    </div>
                    {purchasedNotes.length > 0 && recent.length > 0 && <div className="mt-8">{recentCard}</div>}
                </div>
            </div>
        </div>
    );
};

export default Dashboard;